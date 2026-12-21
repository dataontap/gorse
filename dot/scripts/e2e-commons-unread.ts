/**
 * Commons unread badge E2E (Task #616).
 *
 * Seeds an unread @mention for the seeded demo owner, then drives Playwright
 * Chromium through the real UI to prove:
 *   1. the header Commons indicator (badge-commons-unread) lights up outside
 *      /commons;
 *   2. the sidebar conversation row shows the unread pill (unread-<id>);
 *   3. deep-linking to /commons?c=<id> marks the conversation read and BOTH
 *      badges clear.
 *
 * Prerequisites: dev server on :5000 with ENABLE_TEST_LOGIN=1 (the standard
 * `Start application` workflow), Nix chromium on PATH.
 *
 * Run: npx tsx scripts/e2e-commons-unread.ts
 */

import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { sessionPool } from "@shared/db";
import * as store from "../server/commons-store";

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:5000";

function fail(msg: string): never {
  throw new Error(`FAIL: ${msg}`);
}

async function main() {
  // --- Log in (grab the session cookie via the dev-only test login) ---
  const login = await fetch(`${BASE_URL}/api/dev/test-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (!login.ok) fail(`test-login unavailable (${login.status}) — start the dev server with ENABLE_TEST_LOGIN=1`);
  const me = (await login.json()) as { id: string };
  const cookie = login.headers.get("set-cookie")?.match(/connect\.sid=([^;]+)/);
  if (!cookie) fail("no connect.sid cookie from test-login");
  const myActorId = `human:${me.id}`;
  const cleanupConversationIds: string[] = [];

  // --- Seed: a channel with an unread @mention from another actor ---
  const other = `human:${randomUUID()}`;
  const conv = await store.createConversation({
    type: "channel",
    name: `e2e-unread-${randomUUID().slice(0, 6)}`,
    visibility: "private",
    createdByActorId: myActorId,
    members: [
      { actorId: myActorId, actorKind: "human" },
      { actorId: other, actorKind: "human" },
    ],
  });
  cleanupConversationIds.push(conv.id);
  await store.insertMessage({
    conversationId: conv.id,
    actorId: other,
    actorKind: "human",
    content: "e2e: you were mentioned",
    mentions: [myActorId],
  });
  console.log(`Seeded conversation ${conv.id} with an unread mention for ${myActorId}`);

  const executablePath = execSync("which chromium").toString().trim();
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies([
      { name: "connect.sid", value: decodeURIComponent(cookie[1]), url: BASE_URL },
    ]);
    const page = await context.newPage();

    // 1. Header indicator lights up outside /commons.
    await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="badge-commons-unread"]', { timeout: 15000 })
      .catch(() => fail("header badge (badge-commons-unread) did not appear with an unread mention pending"));
    console.log("PASS: header badge visible with unread mention");

    // 2. Sidebar unread pill on /commons (no conversation selected).
    await page.goto(`${BASE_URL}/commons`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(`[data-testid="unread-${conv.id}"]`, { timeout: 15000 })
      .catch(() => fail(`sidebar unread pill (unread-${conv.id}) did not appear`));
    console.log("PASS: sidebar unread pill visible");

    // 3. Deep-link open clears both badges.
    await page.goto(`${BASE_URL}/commons?c=${conv.id}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="input-commons-message"]', { timeout: 15000 });
    // The read POST + refetch happen async; wait for the pill to disappear.
    await page.waitForSelector(`[data-testid="unread-${conv.id}"]`, { state: "detached", timeout: 15000 })
      .catch(() => fail("sidebar unread pill did not clear after opening the conversation"));
    console.log("PASS: sidebar pill cleared after opening via /commons?c=<id>");

    await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="button-commons-unread"]', { timeout: 15000 });
    const still = await page.$('[data-testid="badge-commons-unread"]');
    if (still) fail("header badge still shows after the conversation was read");
    console.log("PASS: header badge cleared");

    // 4. Mobile uses a drawer and keeps the selected conversation full-width.
    const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await mobileContext.addCookies([
      { name: "connect.sid", value: decodeURIComponent(cookie[1]), url: BASE_URL },
    ]);
    const mobilePage = await mobileContext.newPage();
    try {
      await mobilePage.goto(`${BASE_URL}/commons?c=${conv.id}`, { waitUntil: "domcontentloaded" });
      await mobilePage.waitForSelector('[data-testid="commons-conversation-pane"]', { timeout: 15000 });
      await mobilePage.waitForSelector('[data-testid="text-conversation-title"]', { timeout: 15000 });
      await mobilePage.waitForSelector('[data-testid="input-commons-message"]', { timeout: 15000 });
      const mobileOverflow = await mobilePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      if (mobileOverflow) fail("Commons has horizontal page overflow at 390px");
      console.log("PASS: mobile conversation, history, composer, and width fit");

      await mobilePage.getByTestId("button-open-commons-sidebar").click();
      await mobilePage.waitForSelector('[data-testid="commons-mobile-drawer"]', { timeout: 5000 });
      await mobilePage.getByTestId("button-close-commons-sidebar").click();
      await mobilePage.waitForSelector('[data-testid="commons-mobile-drawer"]', { state: "detached", timeout: 5000 });
      console.log("PASS: mobile sidebar opens and closes with its close control");

      await mobilePage.getByTestId("button-open-commons-sidebar").click();
      await mobilePage.waitForSelector('[data-testid="commons-mobile-drawer"]', { timeout: 5000 });
      await mobilePage.getByTestId("button-commons-sidebar-backdrop").click({ position: { x: 350, y: 5 } });
      await mobilePage.waitForSelector('[data-testid="commons-mobile-drawer"]', { state: "detached", timeout: 5000 });
      console.log("PASS: mobile sidebar closes from the backdrop");

      // Creation controls must have one active dialog on mobile even though
      // the desktop sidebar markup remains mounted for the responsive layout.
      await mobilePage.getByTestId("button-open-commons-sidebar").click();
      const channelName = `e2e-responsive-${randomUUID().slice(0, 6)}`;
      await mobilePage.getByTestId("button-new-channel").click();
      await mobilePage.getByTestId("input-channel-name").fill(channelName);
      const channelResponsePromise = mobilePage.waitForResponse(
        (response) =>
          response.url().endsWith("/api/commons/conversations") &&
          response.request().method() === "POST",
      );
      await mobilePage.getByTestId("button-create-channel").click();
      const channelResponse = await channelResponsePromise;
      const createdChannel = (await channelResponse.json()) as { conversation: { id: string } };
      cleanupConversationIds.push(createdChannel.conversation.id);
      await mobilePage.waitForSelector('[data-testid="commons-mobile-drawer"]', { state: "detached", timeout: 5000 });
      console.log("PASS: mobile channel creation uses a single active dialog");

      await mobilePage.getByTestId("button-open-commons-sidebar").click();
      await mobilePage.getByTestId("button-new-dm").click();
      await mobilePage.locator('[data-testid^="checkbox-actor-"]').first().check();
      const dmResponsePromise = mobilePage.waitForResponse(
        (response) =>
          response.url().endsWith("/api/commons/conversations") &&
          response.request().method() === "POST",
      );
      await mobilePage.getByTestId("button-create-dm").click();
      const dmResponse = await dmResponsePromise;
      const createdDm = (await dmResponse.json()) as { conversation: { id: string } };
      cleanupConversationIds.push(createdDm.conversation.id);
      await mobilePage.waitForSelector('[data-testid="commons-mobile-drawer"]', { state: "detached", timeout: 5000 });
      console.log("PASS: mobile DM creation uses a single active dialog");

      await mobilePage.getByTestId("button-open-commons-sidebar").click();
      await mobilePage.getByTestId("commons-mobile-drawer").getByTestId(`conversation-${conv.id}`).click();
      await mobilePage.waitForSelector('[data-testid="commons-mobile-drawer"]', { state: "detached", timeout: 5000 });
      await mobilePage.waitForSelector('[data-testid="text-conversation-title"]', { timeout: 5000 });
      console.log("PASS: selecting a mobile conversation closes the drawer");
    } finally {
      await mobileContext.close();
    }

    // 5. Desktop sidebar collapses and restores without losing the conversation.
    await page.goto(`${BASE_URL}/commons?c=${conv.id}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="commons-conversation-pane"]', { timeout: 15000 });
    const desktopPane = page.getByTestId("commons-conversation-pane");
    const expandedWidth = await desktopPane.evaluate((el) => el.getBoundingClientRect().width);
    await page.getByTestId("button-collapse-commons-sidebar").click();
    await page.waitForSelector('[data-testid="button-open-commons-sidebar"]', { timeout: 5000 });
    await page.waitForTimeout(250);
    const collapsedWidth = await desktopPane.evaluate((el) => el.getBoundingClientRect().width);
    if (collapsedWidth <= expandedWidth) fail("desktop conversation pane did not expand when sidebar collapsed");
    await page.getByTestId("button-open-commons-sidebar").click();
    await page.waitForSelector('[data-testid="button-collapse-commons-sidebar"]', { timeout: 5000 });
    await page.waitForSelector('[data-testid="input-commons-message"]', { timeout: 5000 });
    console.log("PASS: desktop sidebar collapses and reopens");

    console.log("ALL PASS");
  } finally {
    await browser.close();
    for (const conversationId of cleanupConversationIds) {
      await sessionPool.query(`DELETE FROM commons_conversations WHERE id = $1`, [conversationId]).catch(() => {});
    }
    await sessionPool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
