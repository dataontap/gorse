#!/usr/bin/env node
// Automated guard for the swagger-ui-express multi-mount gotcha (Task #585).
//
// swagger-ui-express keeps module-level state, so a careless second mount can
// silently make /api-docs render the WRONG spec (this actually happened: the
// full platform docs rendered the tiny OXIO Webhooks spec). Each mounted UI
// serves a generated `swagger-ui-init.js` that embeds the spec URL it will
// load — this script hits every mounted UI on the running dev server and
// verifies each one points at its own spec URL, failing loudly on any
// collision or fallback.
//
// Requirements: the dev server must be running on BASE_URL (default
// http://localhost:5000) with ENABLE_TEST_LOGIN=1 (the standard dev workflow
// already sets this) so the script can obtain an admin session cookie.

const BASE_URL = process.env.SWAGGER_CHECK_BASE_URL || "http://localhost:5000";
const FULL_DOCS_SPEC_URL = "/api/docs/openapi";

let failures = 0;
const fail = (msg) => {
  failures++;
  console.error(`FAIL: ${msg}`);
};
const pass = (msg) => console.log(`ok: ${msg}`);

async function waitForServer(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`).catch(() => fetch(BASE_URL));
      if (r) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Server at ${BASE_URL} did not become reachable within ${timeoutMs / 1000}s`);
}

async function login() {
  const res = await fetch(`${BASE_URL}/api/dev/test-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  if (res.status === 404) {
    throw new Error(
      "POST /api/dev/test-login returned 404. This check needs the dev server " +
        "started with ENABLE_TEST_LOGIN=1 (the 'Start application' workflow sets it).",
    );
  }
  if (!res.ok) {
    throw new Error(`dev test-login failed: HTTP ${res.status} ${await res.text()}`);
  }
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const sid = setCookie.find((c) => c.startsWith("connect.sid="));
  if (!sid) throw new Error("dev test-login did not return a connect.sid session cookie");
  return sid.split(";")[0];
}

// Extract the spec URL(s) that a swagger-ui-init.js will load. Covers both the
// `"url": "..."` option and any `"urls": [...]` multi-spec configuration.
function extractSpecUrls(initJs) {
  const urls = new Set();
  for (const m of initJs.matchAll(/"url"\s*:\s*"([^"]+)"/g)) urls.add(m[1]);
  for (const m of initJs.matchAll(/url:\s*'([^']+)'/g)) urls.add(m[1]);
  return [...urls];
}

async function fetchInitJs(mountPath, cookie) {
  const res = await fetch(`${BASE_URL}${mountPath}/swagger-ui-init.js`, {
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  if (res.status !== 200) {
    throw new Error(`GET ${mountPath}/swagger-ui-init.js -> HTTP ${res.status} (expected 200 with an admin session)`);
  }
  return res.text();
}

async function main() {
  await waitForServer();
  const cookie = await login();

  // Discover the OXIO spec mounts from the server itself so a newly added
  // spec is automatically covered by this check.
  const specsRes = await fetch(`${BASE_URL}/api/admin/developer/docs/oxio-specs`, {
    headers: { Cookie: cookie },
  });
  if (!specsRes.ok) {
    throw new Error(`GET /api/admin/developer/docs/oxio-specs -> HTTP ${specsRes.status}`);
  }
  const { specs } = await specsRes.json();
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new Error("No OXIO specs returned by /api/admin/developer/docs/oxio-specs — cannot verify mounts");
  }

  // Every mount we expect, with the exact spec URL its UI must load.
  const mounts = [
    { path: "/api-docs", expected: FULL_DOCS_SPEC_URL },
    ...specs.map((s) => ({ path: s.swaggerUrl, expected: s.specUrl })),
  ];

  const seen = new Map(); // specUrl -> mountPath (collision detection)
  for (const { path: mountPath, expected } of mounts) {
    let urls;
    try {
      urls = extractSpecUrls(await fetchInitJs(mountPath, cookie));
    } catch (err) {
      fail(String(err.message ?? err));
      continue;
    }
    if (urls.length === 0) {
      fail(`${mountPath}: swagger-ui-init.js contains no spec URL at all`);
      continue;
    }
    if (!urls.includes(expected)) {
      fail(`${mountPath}: expected spec URL ${expected} but init.js points at: ${urls.join(", ")}`);
      continue;
    }
    const wrong = urls.filter((u) => u !== expected);
    if (wrong.length > 0) {
      fail(`${mountPath}: also references unexpected spec URL(s): ${wrong.join(", ")}`);
      continue;
    }
    if (seen.has(expected)) {
      fail(`${mountPath}: spec URL ${expected} is already used by ${seen.get(expected)} — mounts collide`);
      continue;
    }
    seen.set(expected, mountPath);
    pass(`${mountPath} -> ${expected}`);
  }

  if (failures > 0) {
    console.error(`\nswagger-mounts check FAILED (${failures} problem${failures === 1 ? "" : "s"}).`);
    console.error("See .agents/memory/swagger-multi-mount.md for the multi-mount gotcha and how to fix it.");
    process.exit(1);
  }
  console.log(`\nswagger-mounts check passed: ${mounts.length} Swagger UI mounts each load their own spec.`);
}

main().catch((err) => {
  console.error(`FAIL: ${err.message ?? err}`);
  process.exit(1);
});
