/**
 * Browser regression for Agent preview navigation.
 *
 * Run against a development server with:
 *   AGENT_PREVIEW_BASE_URL=http://127.0.0.1:5000 npx tsx scripts/check-agent-preview-navigation.ts
 *
 * Only the seeded demo-owner test login is real. Admin/role variants and ticket
 * responses are isolated browser fixtures; role-view APIs are intercepted, so
 * the script never changes a user's permanent role or carrier data.
 */
import assert from "node:assert/strict";
import { chromium, type BrowserContext, type Page } from "playwright";
import { expect } from "playwright/test";

const baseURL =
  process.env.AGENT_PREVIEW_BASE_URL ??
  process.env.BASE_URL ??
  "http://127.0.0.1:5000";

type Role = "owner" | "admin" | "agent" | "user" | "tester" | "partner" | "curp";

async function goto(page: Page, path: string) {
  await page.goto(path, { waitUntil: "domcontentloaded", timeout: 15_000 });
}

async function installNoopAgentHeartbeat(page: Page) {
  // Avoid changing the agent's presence while AgentLayout mounts/unmounts.
  await page.route("**/api/support-agent/me/heartbeat", (route) =>
    route.fulfill({ status: 204 }),
  );
}

async function dismissNpsIfPresent(page: Page) {
  const snooze = page.getByTestId("button-nps-snooze");
  try {
    await snooze.waitFor({ state: "visible", timeout: 2_000 });
    await snooze.click();
  } catch {
    // The survey is optional and does not appear on every account/session.
  }
}

async function installRoleFixture(
  context: BrowserContext,
  initialRole: Role,
  initialView: Role | null = null,
) {
  let viewAsRole = initialView;
  const page = await context.newPage();
  const effectiveRole = () => viewAsRole ?? initialRole;

  await page.route("**/api/auth/user", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: `fixture-${initialRole}`,
        email: `${initialRole}.fixture@local`,
        name: `Fixture ${initialRole}`,
        firstName: "Fixture",
        lastName: initialRole,
        role: effectiveRole(),
        realRole: initialRole,
        viewAsRole,
        enabled: true,
      }),
    }),
  );
  await page.route("**/api/auth/role-view", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { role: Role };
      viewAsRole = body.role;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ viewAsRole, realRole: initialRole, role: viewAsRole }),
      });
    }
    if (route.request().method() === "DELETE") {
      viewAsRole = null;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ viewAsRole: null, realRole: initialRole, role: initialRole }),
      });
    }
    return route.fallback();
  });
  await installNoopAgentHeartbeat(page);
  return { page, getViewAsRole: () => viewAsRole };
}

async function installRouteHistory(page: Page) {
  await page.addInitScript(() => {
    const entries: string[] = [];
    (window as any).__agentPreviewRouteHistory = entries;
    const push = history.pushState.bind(history);
    const replace = history.replaceState.bind(history);
    history.pushState = ((data: unknown, title: string, url?: string | URL | null) => {
      const result = push(data, title, url);
      entries.push(location.pathname);
      return result;
    }) as History["pushState"];
    history.replaceState = ((data: unknown, title: string, url?: string | URL | null) => {
      const result = replace(data, title, url);
      entries.push(location.pathname);
      return result;
    }) as History["replaceState"];
  });
}

async function clearRouteHistory(page: Page) {
  await page.evaluate(() => { (window as any).__agentPreviewRouteHistory.length = 0; });
}

async function readRouteHistory(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window as any).__agentPreviewRouteHistory]);
}

async function holdNextAuthUserResponse(page: Page, mode: "continue" | "fallback") {
  let armed = false;
  let markHeld!: () => void;
  let releaseResponse!: () => void;
  const held = new Promise<void>((resolve) => { markHeld = resolve; });
  await page.route("**/api/auth/user", async (route) => {
    if (armed && route.request().method() === "GET") {
      armed = false;
      markHeld();
      await new Promise<void>((resolve) => { releaseResponse = resolve; });
    }
    return mode === "fallback" ? route.fallback() : route.continue();
  });
  return {
    arm() { armed = true; },
    async waitUntilHeld() {
      await Promise.race([
        held,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for held /api/auth/user response")), 5_000),
        ),
      ]);
    },
    release() {
      assert(releaseResponse, "auth response was not held");
      releaseResponse();
    },
  };
}

async function assertNoPreviewBounce(page: Page) {
  const paths = await readRouteHistory(page);
  assert(paths.length > 0, "expected the role-preview action to navigate");
  assert.equal(new URL(page.url()).pathname, "/me");
  assert(!paths.includes("/agent"), `preview bounced through /agent: ${paths.join(" -> ")}`);
  assert(!paths.includes("/"), `preview bounced through /: ${paths.join(" -> ")}`);
  assert(paths.includes("/me"), `preview did not navigate to /me: ${paths.join(" -> ")}`);
}

async function freshOwnerContext(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
    timezoneId: "UTC",
  });
  const login = await context.request.post("/api/dev/test-login", { data: {} });
  assert.equal(login.status(), 200, "fresh demo-owner login should succeed");
  assert.equal((await login.json()).role, "owner");
  return context;
}

async function runMissingCases(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  // Fresh real Owner -> Role Management's explicit button. Hold the first auth
  // refresh after POST so premature navigation can be distinguished.
  {
    const context = await freshOwnerContext(browser);
    const page = await context.newPage();
    await installRouteHistory(page);
    await installNoopAgentHeartbeat(page);
    const authHold = await holdNextAuthUserResponse(page, "continue");
    await goto(page, "/admin/role-management");
    await expect(page.getByTestId("button-role-view-agent")).toBeVisible();
    await clearRouteHistory(page);
    authHold.arm();
    await page.getByTestId("button-role-view-agent").click();
    await authHold.waitUntilHeld();
    assert.equal(new URL(page.url()).pathname, "/admin/role-management");
    assert.deepEqual(await readRouteHistory(page), [], "must not navigate before refreshed auth resolves");
    authHold.release();
    await expect(page).toHaveURL(/\/me$/);
    await assertNoPreviewBounce(page);
    const auth = await page.evaluate(async () => {
      const response = await fetch("/api/auth/user");
      const user = await response.json();
      return { role: user.role, realRole: user.realRole, viewAsRole: user.viewAsRole };
    });
    assert.deepEqual(auth, { role: "agent", realRole: "owner", viewAsRole: "agent" });
    await dismissNpsIfPresent(page);
    await page.route("**/api/support-agent/tickets*", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
    );
    await page.locator('[data-testid="link-subscriber-nav-agent"]:visible').first().click();
    await expect(page).toHaveURL(/\/agent$/);
    await page.getByTestId("link-agent-account").click();
    await expect(page).toHaveURL(/\/me$/);
    await dismissNpsIfPresent(page);
    await page.getByTestId("button-restore-role-banner").click();
    await page.getByTestId("button-exit-role-view").click();
    await expect(page).toHaveURL(/\/$/);
    await context.close();
  }

  // Fresh Admin fixture -> the real button on /admin/role-management. Only
  // auth/role-view are fixtures; this does not require a real Admin account.
  {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 900 },
      timezoneId: "UTC",
    });
    const { page } = await installRoleFixture(context, "admin");
    await installRouteHistory(page);
    const authHold = await holdNextAuthUserResponse(page, "fallback");
    await goto(page, "/admin/role-management");
    await expect(page.getByTestId("button-role-view-agent")).toBeVisible();
    await clearRouteHistory(page);
    authHold.arm();
    await page.getByTestId("button-role-view-agent").click();
    await authHold.waitUntilHeld();
    assert.equal(new URL(page.url()).pathname, "/admin/role-management");
    assert.deepEqual(await readRouteHistory(page), [], "Admin preview waits for effective auth");
    authHold.release();
    await expect(page).toHaveURL(/\/me$/);
    await assertNoPreviewBounce(page);
    await context.close();
  }

  // Fresh real Owner -> Admin dashboard RoleSwitcher (not only Owner Home).
  {
    const context = await freshOwnerContext(browser);
    const page = await context.newPage();
    await installRouteHistory(page);
    await installNoopAgentHeartbeat(page);
    const authHold = await holdNextAuthUserResponse(page, "continue");
    await goto(page, "/admin");
    await expect(page.getByTestId("button-role-switcher")).toBeVisible();
    await page.getByTestId("button-role-switcher").click();
    await expect(page.getByTestId("menu-role-view-agent")).toBeVisible();
    await clearRouteHistory(page);
    authHold.arm();
    await page.getByTestId("menu-role-view-agent").click();
    await authHold.waitUntilHeld();
    assert.equal(new URL(page.url()).pathname, "/admin");
    assert.deepEqual(await readRouteHistory(page), [], "RoleSwitcher waits for refreshed auth");
    authHold.release();
    await expect(page).toHaveURL(/\/me$/);
    await assertNoPreviewBounce(page);
    await dismissNpsIfPresent(page);
    await page.getByTestId("button-restore-role-banner").click();
    await page.getByTestId("button-exit-role-view").click();
    await expect(page).toHaveURL(/\/$/);
    await context.close();
  }
}

async function main() {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.AGENT_PREVIEW_BROWSER_EXECUTABLE
      ? { executablePath: process.env.AGENT_PREVIEW_BROWSER_EXECUTABLE }
      : {}),
  });
  try {
    if (process.env.AGENT_PREVIEW_MISSING_ONLY === "1") {
      await runMissingCases(browser);
      console.log("Missing Agent preview navigation cases passed.");
      return;
    }
    // Real seeded Owner journey. The dev-login endpoint only authenticates the
    // pre-seeded demo owner and the temporary preview remains session-scoped.
    const ownerContext = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 900 },
      timezoneId: "UTC",
    });
    const login = await ownerContext.request.post("/api/dev/test-login", { data: {} });
    assert.equal(login.status(), 200, "demo-owner test login should succeed");
    const loginBody = await login.json();
    assert.equal(loginBody.role, "owner");
    const ownerPage = await ownerContext.newPage();
    await installNoopAgentHeartbeat(ownerPage);
    await goto(ownerPage, "/");
    await expect(ownerPage.getByTestId("button-home-role-preview-agent")).toBeVisible();
    await ownerPage.getByTestId("button-home-role-preview-agent").click();
    await expect(ownerPage).toHaveURL(/\/me$/);
    await expect(ownerPage.getByTestId("heading-me-home")).toBeVisible();
    await dismissNpsIfPresent(ownerPage);
    assert.deepEqual(await ownerPage.evaluate(async () => {
      const response = await fetch("/api/auth/user");
      const user = await response.json();
      return { realRole: user.realRole, viewAsRole: user.viewAsRole };
    }), { realRole: "owner", viewAsRole: "agent" });

    // Stub ticket reads so loading/empty/error states are deterministic and
    // never depend on or mutate live ticket data.
    let ticketMode: "hold" | "empty" | "error" = "hold";
    let releaseHeldTicket!: () => void;
    await ownerPage.route("**/api/support-agent/tickets*", async (route) => {
      if (ticketMode === "hold") {
        await new Promise<void>((resolve) => { releaseHeldTicket = resolve; });
        return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
      }
      if (ticketMode === "error") {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ message: "Fixture queue failure" }),
        });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });

    // Subscriber Agent workspace link -> direct Agent queue, with controlled
    // loading, empty, and error states.
    await ownerPage.locator('[data-testid="link-subscriber-nav-agent"]:visible').first().click();
    await expect(ownerPage).toHaveURL(/\/agent$/);
    await expect(ownerPage.getByText("Loading…")).toBeVisible();
    ticketMode = "empty";
    releaseHeldTicket();
    await expect(ownerPage.getByText("No tickets match these filters.")).toBeVisible();
    ticketMode = "error";
    await ownerPage.getByTestId("button-refresh-queue").click();
    await expect(ownerPage.getByRole("alert")).toContainText("Unable to load tickets");
    ticketMode = "empty";
    await ownerPage.getByTestId("button-refresh-queue").click();
    await expect(ownerPage.getByText("No tickets match these filters.")).toBeVisible();

    // Direct route entry is supported as well as the subscriber-menu journey.
    await goto(ownerPage, "/agent");
    await expect(ownerPage.getByTestId("heading-agent-queue")).toBeVisible();

    // Direct child URL and My account route.
    await goto(ownerPage, "/agent/my-tickets");
    await expect(ownerPage.getByTestId("heading-my-tickets")).toBeVisible();
    await expect(ownerPage.getByText("You have no open tickets")).toBeVisible();
    // Explicit desktop AgentLayout account link (separate from the mobile
    // header link exercised below).
    await ownerPage.getByTestId("link-agent-account").click();
    await expect(ownerPage).toHaveURL(/\/me$/);
    await ownerPage.locator('[data-testid="link-subscriber-nav-agent"]:visible').first().click();
    await expect(ownerPage).toHaveURL(/\/agent$/);
    await goto(ownerPage, "/agent/my-tickets");
    await expect(ownerPage.getByTestId("heading-my-tickets")).toBeVisible();
    await ownerPage.setViewportSize({ width: 390, height: 844 });
    await expect(ownerPage.getByTestId("button-agent-mobile-nav")).toBeVisible();
    await ownerPage.getByTestId("link-agent-mobile-account").click();
    await expect(ownerPage).toHaveURL(/\/me$/);
    await ownerPage.getByTestId("button-open-mobile-nav").click();
    await ownerPage.locator('[data-testid="link-subscriber-nav-agent"]:visible').first().click();
    await expect(ownerPage).toHaveURL(/\/agent$/);

    // Keyboard Escape closes the mobile menu and restores focus to its trigger.
    const agentMenuButton = ownerPage.getByTestId("button-agent-mobile-nav");
    await agentMenuButton.click();
    await expect(ownerPage.getByRole("menu")).toBeVisible();
    await ownerPage.keyboard.press("Escape");
    await expect(ownerPage.getByRole("menu")).toBeHidden();
    await expect(agentMenuButton).toBeFocused();

    // Outside click and selection each close the menu; selection goes to the
    // expected child route.
    await agentMenuButton.click();
    await ownerPage.mouse.click(320, 180);
    await expect(ownerPage.getByRole("menu")).toBeHidden();
    await agentMenuButton.click();
    await ownerPage.getByRole("menuitem", { name: "My Tickets" }).click();
    await expect(ownerPage).toHaveURL(/\/agent\/my-tickets$/);
    await expect(ownerPage.getByRole("menu")).toBeHidden();

    // Expanded preview banner must be above the mobile header/menu, and the
    // collapsed Eye affordance must remain clickable.
    await ownerPage.getByTestId("button-restore-role-banner").click();
    const banner = await ownerPage.getByTestId("banner-role-view").boundingBox();
    const header = await ownerPage.locator("header").boundingBox();
    assert(banner && header);
    assert(banner.y + banner.height <= header.y + 1, "banner must not overlap Agent header");
    await ownerPage.getByTestId("button-agent-mobile-nav").click();
    const menu = await ownerPage.getByRole("menu").boundingBox();
    assert(menu);
    assert(banner.y + banner.height <= menu.y + 1, "banner must not overlap Agent menu");
    await ownerPage.screenshot({ path: "/tmp/agent-preview-navigation-mobile.png" });
    await ownerPage.mouse.click(320, 180);
    await ownerPage.getByTestId("button-minimize-role-banner").click();
    await expect(ownerPage.getByTestId("button-restore-role-banner")).toBeVisible();
    await ownerPage.getByTestId("button-restore-role-banner").click();

    // Exit must clear only the session preview and return the real owner to /.
    await ownerPage.getByTestId("button-exit-role-view").click();
    await expect(ownerPage).toHaveURL(/\/$/);
    const ownerAuth = await ownerPage.evaluate(async () => {
      const response = await fetch("/api/auth/user");
      const user = await response.json();
      return { role: user.role, realRole: user.realRole, viewAsRole: user.viewAsRole };
    });
    assert.deepEqual(ownerAuth, { role: "owner", realRole: "owner", viewAsRole: null });
    await ownerContext.close();

    // Admin Home and header RoleSwitcher variants use intercepted auth and
    // role-view APIs; these are explicit UI fixtures, not real Admin accounts.
    const adminContext = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 900 },
      timezoneId: "UTC",
    });
    const { page: adminPage, getViewAsRole } = await installRoleFixture(adminContext, "admin");
    await goto(adminPage, "/");
    await adminPage.getByTestId("button-home-role-preview-agent").click();
    await expect(adminPage).toHaveURL(/\/me$/);
    assert.equal(getViewAsRole(), "agent");
    await expect(adminPage.getByTestId("heading-me-home")).toBeVisible();

    // Reset only the in-memory fixture to Admin to open the admin dashboard.
    // A fresh fixture page provides the header RoleSwitcher path.
    const switchContext = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 900 },
      timezoneId: "UTC",
    });
    const { page: switchPage, getViewAsRole: switchView } =
      await installRoleFixture(switchContext, "admin");
    await goto(switchPage, "/admin");
    await switchPage.getByTestId("button-role-switcher").click();
    await switchPage.getByTestId("menu-role-view-agent").click();
    await expect(switchPage).toHaveURL(/\/me$/);
    assert.equal(switchView(), "agent");

    // A fresh document/auth refresh at role-management must route Agent
    // preview directly to /me and must not bounce through /agent.
    await goto(switchPage, "/admin/role-management");
    await expect(switchPage).toHaveURL(/\/me$/);
    assert.notEqual(new URL(switchPage.url()).pathname, "/agent");
    await adminContext.close();
    await switchContext.close();

    // Role policy fixtures: real Agent defaults to /agent; previews and
    // non-staff users cannot enter Agent workspace and keep their own landing.
    const policyContext = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 900 },
      timezoneId: "UTC",
    });
    const { page: policyPage } = await installRoleFixture(policyContext, "agent");
    await goto(policyPage, "/");
    await expect(policyPage).toHaveURL(/\/agent$/);
    const destinations: Array<[Role, string]> = [
      ["user", "/me"],
      ["tester", "/me"],
      ["partner", "/partner"],
      ["curp", "/curp"],
    ];
    for (const [role, destination] of destinations) {
      // New isolated fixture page per role keeps role identity fixed for the
      // entire navigation and ensures no stale auth cache leaks between cases.
      const roleContext = await browser.newContext({
        baseURL,
        viewport: { width: 1280, height: 900 },
        timezoneId: "UTC",
      });
      const { page: rolePage } = await installRoleFixture(roleContext, "owner", role);
      await goto(rolePage, "/agent");
      await expect(rolePage).toHaveURL(new RegExp(`${destination.replaceAll("/", "\\/")}$`));
      assert.notEqual(new URL(rolePage.url()).pathname, "/agent");
      await roleContext.close();
    }
    await policyContext.close();
    await runMissingCases(browser);
    console.log("Agent preview navigation regression passed.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
