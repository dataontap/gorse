#!/usr/bin/env tsx

import { accessSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";

const BASE = process.env.E2E_BASE_URL || "http://localhost:5000";
const SCREENSHOT =
  process.env.MCP_UI_SCREENSHOT ||
  "artifacts/oxio-private-mcp-owner.png";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ✓ ${message}`);
}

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
  executablePath = execFileSync("which", ["chromium"], {
    encoding: "utf8",
  }).trim();
}

const browser = await chromium.launch({
  executablePath,
  args: ["--no-sandbox"],
});
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
  });
  const login = await context.request.post(`${BASE}/api/dev/test-login`, {
    data: { email: "demo-owner@oxio.local" },
  });
  check(login.ok(), `development Owner login succeeds (${login.status()})`);

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const fixtureKey = {
    id: "mcp-ui-key",
    name: "Private MCP UI fixture",
    keyPrefix: "mcpui123",
    permissions: [
      "profile:read",
      "invite:create",
      "line:activate",
      "esim:deliver",
      "esim:status",
    ],
    isActive: true,
    rateLimit: 100,
    createdAt: new Date().toISOString(),
  };
  let fixtureClient = {
    id: "mcp_ui_fixture",
    clientId: "mcp_ui_fixture",
    name: "Enterprise UI fixture",
    redirect_uris: ["https://example.test/original-callback"],
    scopes: [...fixtureKey.permissions],
    is_active: 1,
    acp_api_key_id: fixtureKey.id,
    acp_key_name: fixtureKey.name,
    acp_key_prefix: fixtureKey.keyPrefix,
    active_token_count: 1,
    created_at: new Date().toISOString(),
  };
  let patchBody: Record<string, any> | null = null;
  let clientListReads = 0;
  await page.route("**/api/admin/acp-keys", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([fixtureKey]),
    });
  });
  await page.route("**/api/admin/mcp-oauth/clients**", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      patchBody = request.postDataJSON();
      fixtureClient = {
        ...fixtureClient,
        name: patchBody?.name ?? fixtureClient.name,
        redirect_uris: patchBody?.redirectUris ?? fixtureClient.redirect_uris,
        scopes: patchBody?.scopes ?? fixtureClient.scopes,
        is_active:
          patchBody?.isActive === undefined
            ? fixtureClient.is_active
            : patchBody.isActive
              ? 1
              : 0,
      };
      return route.fulfill({ status: 204 });
    }
    if (request.method() === "GET") {
      clientListReads += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([fixtureClient]),
      });
    }
    return route.continue();
  });

  await page.goto(`${BASE}/admin/acp-config`, {
    waitUntil: "commit",
    timeout: 60_000,
  });
  const heading = page.getByTestId("mcp-owner-card-title");
  try {
    await heading.waitFor({ state: "visible", timeout: 90_000 });
  } catch (error) {
    console.error(`Current URL: ${page.url()}`);
    console.error(
      `Visible text: ${(await page.locator("body").innerText().catch(() => "")).slice(0, 1_000)}`,
    );
    console.error(`Page errors: ${pageErrors.join(" | ") || "none"}`);
    console.error(`Console errors: ${consoleErrors.join(" | ") || "none"}`);
    throw error;
  }
  check(await heading.isVisible(), "private MCP Owner card is visible");
  const commerceIntroduction = page.getByTestId("acp-commerce-introduction");
  check(
    await commerceIntroduction.isVisible(),
    "ACP commerce introduction is visible to the Owner",
  );
  for (const [testId, label] of [
    ["acp-benefit-product-catalog", "Product Catalog benefit"],
    ["acp-benefit-trusted-payments", "trusted payments benefit"],
    ["acp-benefit-reliable-checkout", "reliable checkout benefit"],
  ] as const) {
    check(await page.getByTestId(testId).isVisible(), `${label} is visible`);
  }

  const endpoint = page.getByTestId("input-mcp-endpoint");
  const protectedMetadata = page.getByTestId(
    "input-mcp-protected-resource-metadata",
  );
  const authorizationMetadata = page.getByTestId(
    "input-mcp-authorization-server-metadata",
  );
  check(
    (await endpoint.inputValue()).endsWith("/mcp/oxio"),
    "Owner card shows the dedicated MCP endpoint",
  );
  check(
    (await protectedMetadata.inputValue()).includes(
      "/.well-known/oauth-protected-resource/mcp/oxio",
    ),
    "Owner card shows protected-resource discovery",
  );
  check(
    (await authorizationMetadata.inputValue()).endsWith(
      "/.well-known/oauth-authorization-server",
    ),
    "Owner card shows authorization-server discovery",
  );

  const createButton = page.getByTestId("button-create-mcp-client");
  check(await createButton.isVisible(), "Owner can open client creation");
  await createButton.click();
  const createDialog = page.getByRole("dialog");
  await createDialog.waitFor({ state: "visible" });
  check(
    (await createDialog.innerText()).includes(
      "Only permissions granted to that key can be selected",
    ),
    "creation dialog explains backing-key scope containment",
  );
  await createDialog.getByRole("button", { name: "Cancel" }).click();

  const editButton = page.getByTestId(
    `button-edit-mcp-client-${fixtureClient.id}`,
  );
  check(await editButton.isVisible(), "existing client exposes Edit grants");
  await editButton.click();
  const editDialog = page.getByRole("dialog");
  await editDialog.waitFor({ state: "visible" });
  check(
    (await page.getByTestId("input-edit-mcp-name").inputValue()) ===
      fixtureClient.name,
    "Edit grants opens a populated client dialog",
  );
  const updatedRedirect = "https://example.test/updated-callback";
  await page.getByTestId("input-edit-mcp-redirect-0").fill(updatedRedirect);
  await page.getByTestId("checkbox-edit-mcp-scope-esim-status").uncheck();
  await editDialog.getByRole("button", { name: "Save changes" }).click();
  await editDialog.waitFor({ state: "hidden" });
  check(
    patchBody?.redirectUris?.[0] === updatedRedirect &&
      !patchBody?.scopes?.includes("esim:status"),
    "saving edit grants PATCHes the changed redirect and scopes",
  );
  check(clientListReads >= 2, "saving edit grants refreshes the client list");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("heading", { name: "ACP Configuration" }).scrollIntoViewIfNeeded();
  check(
    await page.getByTestId("button-create-acp-key").isVisible(),
    "Create API Key remains visible on mobile",
  );
  check(
    await page.getByTestId("acp-benefit-product-catalog").isVisible(),
    "ACP benefits remain visible on mobile",
  );
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  check(!hasHorizontalOverflow, "ACP page has no mobile horizontal overflow");

  const unexpectedPageErrors = pageErrors.filter(
    (message) => !message.includes("WebSocket"),
  );
  const unexpectedConsoleErrors = consoleErrors.filter(
    (message) => !message.includes("WebSocket"),
  );
  check(
    unexpectedPageErrors.length === 0,
    "Owner screen has no MCP-related page exceptions",
  );
  check(
    unexpectedConsoleErrors.length === 0,
    "Owner screen has no MCP-related browser console errors",
  );

  await page.evaluate(() => window.scrollTo(0, 0));
  mkdirSync("artifacts", { recursive: true });
  await page.screenshot({ path: SCREENSHOT, fullPage: false });
  console.log(`  ✓ captured ${SCREENSHOT}`);
} finally {
  await browser.close();
}