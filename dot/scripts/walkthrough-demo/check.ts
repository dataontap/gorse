/** Reproducible integration test. Use check.sh, never run against an application database. */
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import express from "express";
import { chromium } from "playwright";
import { sessionPool as db } from "@shared/db";
import { walkthroughRecorderRouter } from "../../server/walkthrough-recorder-routes";
import { walkthroughsRouter } from "../../server/routes-walkthroughs";
import { seedWalkthroughScenarios } from "../../server/walkthrough-scenarios";
import { installWalkthroughDefaults } from "../../server/walkthrough-defaults";
import { expireWalkthroughClaims } from "../../server/walkthrough-jobs";
import { publicMediaRouter } from "../../server/routes-media-content";
import { registerDevTestLoginRoute } from "../../server/dev-test-login";
import { captureAvailability } from "../../server/walkthrough-capture";
const checkedUrl = new URL(process.env.DATABASE_URL!);
if (
  checkedUrl.pathname !== "/walkthrough_check" ||
  !/^\/tmp\/fixture-pg\.[\w]+$/.test(
    checkedUrl.searchParams.get("host") || "",
  ) ||
  process.env.NODE_ENV !== "production"
)
  throw new Error("Requires disposable test cluster");
const src = await fs.readFile("server/index.ts", "utf8");
const cookie = randomUUID(),
  sub = randomUUID(),
  token = randomUUID(),
  revision = (
    await fs.readFile(
      "generated-artifacts/walkthrough/site/revision.txt",
      "utf8",
    )
  ).trim();
await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,role text,enabled boolean); INSERT INTO users VALUES('operator','owner',true),('sub','user',true);
 CREATE TABLE cms_assets(id varchar PRIMARY KEY DEFAULT gen_random_uuid(),name text,type text,mime_type text,file_size int,gcp_storage_uri text,status text,uploaded_by text);
 CREATE TABLE notifications(id varchar PRIMARY KEY,user_id varchar,title text,category text,message text,metadata jsonb)`);
for (const name of [
  "media_assets",
  "media_blobs",
  "walkthrough_scenarios",
  "walkthrough_runs",
]) {
  const ddl = src.match(
    new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\([\\s\\S]*?\\n      \\)`),
  );
  assert(ddl);
  await db.query(ddl[0]);
}
for (const m of src.matchAll(
  /CREATE UNIQUE INDEX IF NOT EXISTS walkthrough_runs_[^`]+/g,
))
  await db.query(m[0]);
await db.query(
  await fs.readFile("migrations/0036_walkthrough_recorder.sql", "utf8"),
);
await seedWalkthroughScenarios();
assert.equal(await installWalkthroughDefaults(), 5);
assert.equal(await installWalkthroughDefaults(), 0);
console.log("Five reviewed defaults imported; reinstall added zero.");
const q = async (sql: string, args: any[] = []) =>
  (await db.query(sql, args)).rows;
let aiCalls = 0;
function serving() {
  const app = express();
  app.use("/api/walkthrough-recorder", walkthroughRecorderRouter);
  app.use(express.json());
  registerDevTestLoginRoute(app);
  app.use((req: any, _res, next) => {
    const id = req.headers.cookie?.match(/check-session=([\w-]+)/)?.[1];
    const role = id === cookie ? "owner" : id === sub ? "user" : null;
    req.user = role
      ? { role, id: role === "owner" ? "operator" : "sub" }
      : null;
    req.session = {};
    req.isAuthenticated = () => !!role;
    next();
  });
  app.use((req, res, next) => {
    if (req.path.includes("/article")) {
      aiCalls++;
      return res.sendStatus(418);
    }
    next();
  });
  app.use("/api/admin/walkthroughs", walkthroughsRouter);
  app.use("/api/media", publicMediaRouter);
  app.get("/api/auth/user", (req, res) => res.json(req.user));
  app.get("/api/recovery-status", (_, res) => res.json({}));
  app.get("/api/*", (_, res) => res.json([]));
  app.use(express.static("generated-artifacts/walkthrough/site"));
  app.get("*", (_, res) =>
    res.sendFile(
      path.resolve("generated-artifacts/walkthrough/site/index.html"),
    ),
  );
  return app;
}
async function listen(port = 0) {
  const s = serving().listen(port, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  return s;
}
let server = await listen(),
  port = (server.address() as any).port;
const origin = `http://127.0.0.1:${port}`,
  api = "/api/admin/walkthroughs";
async function request(
  url: string,
  method = "GET",
  body?: any,
  headers: Record<string, string> = {},
) {
  return fetch(origin + url, {
    method,
    headers: {
      cookie: `check-session=${cookie}`,
      "Content-Type": "application/json",
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const machine = (
  url: string,
  body: any = {},
  headers: Record<string, string> = {},
) =>
  request("/api/walkthrough-recorder/" + url, "POST", body, {
    Authorization: "Bearer " + token,
    ...headers,
  });
const browser = await chromium.launch({
  executablePath: execFileSync("which", ["chromium"], {
    encoding: "utf8",
  }).trim(),
  args: ["--no-sandbox"],
});
try {
  assert.equal(captureAvailability().available, false);
  assert.equal((await request("/api/dev/test-login", "POST", {})).status, 404);
  assert.equal((await request(api, "GET", null, { cookie: "" })).status, 401);
  assert.equal(
    (await request(api, "GET", null, { cookie: `check-session=${sub}` }))
      .status,
    403,
  );
  assert.equal(
    (await (await request(api + "/availability")).json()).available,
    false,
  );
  const list = await (await request(api)).json();
  assert.equal(list.length, 5);
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  await ctx.addCookies([{ name: "check-session", value: cookie, url: origin }]);
  const page = await ctx.newPage();
  await page.goto(origin + "/admin/walkthroughs");
  await page.locator("video").first().waitFor();
  assert.equal(await page.locator("video").count(), 5);
  for (const s of list) {
    const run = s.lastSuccessfulRun;
    assert(run.finishedAt);
    const vid = page.getByTestId(`scenario-${s.slug}`).locator("video");
    await vid.evaluate(async (v: HTMLVideoElement) => {
      v.muted = true;
      await v.play();
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("No decoded frame")), 5000);
        v.requestVideoFrameCallback(() => {
          clearTimeout(t);
          resolve();
        });
      });
      v.pause();
    });
    for (const url of [
      `/api/media/${run.videoAssetId}/thumbnail`,
      ...run.screenshotAssetIds.map((id: string) => `/api/media/${id}/file`),
    ])
      assert.equal((await request(url)).status, 200);
    assert.equal(
      (
        await request(`/api/media/${run.videoAssetId}/file`, "GET", null, {
          cookie: `check-session=${sub}`,
        })
      ).status,
      403,
    );
  }
  console.log(
    "All five protected recordings played; posters, screenshots, mobile width and role restrictions checked.",
  );
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  process.env.WALKTHROUGH_APP_REVISION = revision;
  process.env.WALKTHROUGH_RECORDER_TOKEN = token;
  assert.equal(
    (await (await request(api + "/availability")).json()).available,
    false,
  );
  assert.equal(
    (await request("/api/walkthrough-recorder/claim", "POST", { revision }))
      .status,
    401,
  );
  assert.equal((await (await machine("claim", { revision })).json()).job, null);
  const s = list.find((s: any) => s.slug === "brand-management");
  await page.reload();
  const button = page.getByTestId(`button-capture-${s.slug}`);
  await button.click();
  await page.getByText("It’s safe to leave.", { exact: false }).waitFor();
  const run = (
    await q("SELECT * FROM walkthrough_runs WHERE status=$1", ["queued"])
  )[0];
  assert(run);
  assert.equal(
    (
      await request(
        `${api}/${s.id}/capture`,
        "POST",
        {},
        { "Idempotency-Key": randomUUID() },
      )
    ).status,
    409,
  );
  const replay = await request(
    `${api}/${s.id}/capture`,
    "POST",
    {},
    { "Idempotency-Key": run.request_key },
  );
  assert.equal((await replay.json()).id, run.id);
  await page.goto("about:blank");
  // Worker runs as its own process with NO serving DB, session, provider or AI keys.
  const worker = promisify(execFile)(
    "node_modules/.bin/tsx",
    ["scripts/walkthrough-demo/worker.ts", "--once"],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
        ENABLE_TEST_LOGIN: "1",
        WALKTHROUGH_CONSOLE_URL: origin,
        WALKTHROUGH_RECORDER_TOKEN: token,
      },
      timeout: 120000,
    },
  );
  for (let i = 0; i < 100; i++) {
    if (
      (await q("SELECT status FROM walkthrough_runs WHERE id=$1", [run.id]))[0]
        .status === "recording"
    )
      break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(
    (await q("SELECT status FROM walkthrough_runs WHERE id=$1", [run.id]))[0]
      .status,
    "recording",
  );
  assert.equal((await (await machine("claim", { revision })).json()).job, null);
  await expireWalkthroughClaims();
  await new Promise<void>((r) => {
    server.close(() => r());
    server.closeAllConnections();
  });
  server = await listen(port);
  await page.goto(origin + "/admin/walkthroughs?scenario=" + s.id);
  await page.getByTestId(`run-${run.id}`).waitFor();
  const result = await worker;
  const ready = (
    await q("SELECT * FROM walkthrough_runs WHERE id=$1", [run.id])
  )[0];
  assert.equal(ready.status, "ready", result.stderr);
  assert.notEqual(ready.video_asset_id, s.lastSuccessfulRun.videoAssetId);
  assert.equal(
    (
      await machine(
        `jobs/${run.id}/result`,
        {},
        { "X-Recording-Claim": ready.claim_id },
      )
    ).status,
    200,
  );
  assert.equal(
    (await q("SELECT user_id, metadata FROM notifications")).length,
    1,
  );
  assert.deepEqual(
    (await q("SELECT user_id, metadata FROM notifications"))[0],
    {
      user_id: "operator",
      metadata: { redirectUrl: `/admin/walkthroughs?scenario=${s.id}` },
    },
  );
  console.log(
    "One refresh survived departure and console restart; duplicate requests/claims/results did not duplicate media or notification.",
  );
  const raced = await Promise.all(
    [1, 2].map(() =>
      request(
        `${api}/${s.id}/capture`,
        "POST",
        {},
        { "Idempotency-Key": randomUUID() },
      ),
    ),
  );
  assert.deepEqual(raced.map((r) => r.status).sort(), [202, 409]);
  const again = await raced.find((r) => r.status === 202)!.json();
  const claimed = await Promise.all(
    [1, 2].map(
      async () => (await (await machine("claim", { revision })).json()).job,
    ),
  );
  assert.equal(claimed.filter(Boolean).length, 1);
  const c = claimed.find(Boolean);
  assert.equal(c.id, again.id);
  assert.equal(
    (
      await machine(
        `jobs/${c.id}/progress`,
        { processing: true },
        { "X-Recording-Claim": randomUUID() },
      )
    ).status,
    409,
  );
  const corrupt = Buffer.from("invalid"),
    digest = (x: Buffer | string) =>
      createHash("sha256").update(x).digest("hex");
  const { checkedScenario } = await import("../../server/walkthrough-contract");
  assert.throws(() =>
    checkedScenario({
      ...c.scenario,
      steps: [{ path: "//example.invalid", label: "X", caption: "X" }],
    }),
  );
  assert.throws(() =>
    checkedScenario({
      ...c.scenario,
      steps: [{ ...c.scenario.steps[0], script: "invalid" }],
    }),
  );
  const fake = {
    runId: c.id,
    revision,
    scenarioHash: digest(JSON.stringify(checkedScenario(c.scenario))),
    hashes: Array(c.scenario.steps.length + 2).fill(digest(corrupt)),
    video: corrupt.toString("base64"),
    poster: corrupt.toString("base64"),
    shots: c.scenario.steps.map(() => corrupt.toString("base64")),
  };
  assert.equal(
    (
      await machine(`jobs/${c.id}/result`, fake, {
        "X-Recording-Claim": c.claim,
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await machine(
        `jobs/${c.id}/result`,
        { ...fake, runId: randomUUID() },
        { "X-Recording-Claim": c.claim },
      )
    ).status,
    409,
  );
  await db.query(
    `UPDATE walkthrough_runs SET lease_until=now()-interval '1 second' WHERE id=$1`,
    [c.id],
  );
  await expireWalkthroughClaims();
  assert.equal(
    (
      await machine(
        `jobs/${c.id}/progress`,
        { processing: true },
        { "X-Recording-Claim": c.claim },
      )
    ).status,
    409,
  );
  await db.query(
    "UPDATE walkthrough_recorder_presence SET seen_at=now()-interval '1 hour'",
  );
  const failed = (await (await request(api)).json()).find(
    (x: any) => x.id === s.id,
  );
  assert.equal(failed.latestRun.status, "failed");
  assert.equal(failed.lastSuccessfulRun.id, ready.id);
  assert.equal(
    Date.parse(failed.lastSuccessfulRun.finishedAt),
    ready.finished_at.getTime(),
  );
  assert.equal(
    (await request(`${api}/runs/${c.id}/retry`, "POST", {})).status,
    409,
  );
  await machine("claim", { revision });
  const retry = await (
    await request(`${api}/runs/${c.id}/retry`, "POST", {})
  ).json();
  assert.equal(
    (await (await request(`${api}/runs/${c.id}/retry`, "POST", {})).json()).id,
    retry.id,
  );
  assert.equal((await q("SELECT * FROM notifications")).length, 2);
  assert.equal(aiCalls, 0);
  assert.equal(await installWalkthroughDefaults(), 0);
  console.log(
    "Expired claims failed once, prior playback/time preserved, offline retry refused, explicit retry deduplicated; no article request.",
  );
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections();
  await db.end();
}

// Other legacy route modules register persistent timers. All assertions and the database cleanup completed.
process.exit(0);
