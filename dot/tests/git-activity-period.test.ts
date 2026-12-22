import "./helpers/github-fixture";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { gitActivityRouter } from "../server/routes-git-activity";
import {
  ACTIVITY_PERIOD_HOURS,
  activityPeriodDays,
  activityPeriodCacheKey,
  getActivityPeriodBounds,
  parseActivityPeriodHours,
} from "../shared/git-activity-period";
import { parseLocalNumstat } from "../server/git-activity";
import {
  getGithubActivityPeriod,
  getGithubCommitsBetween,
  getGithubDeploymentsBetween,
  getGithubBranches,
  resetGithubActivityCachesForTests,
} from "../server/github-activity";
import { GITHUB_BRANCH } from "../server/github-transport";
import { db } from "../shared/db";

const root = resolve(import.meta.dirname, "..");
const reportingBranch = GITHUB_BRANCH;

function jsonResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function requestWithRole(role: string | undefined, hours: string): Promise<Response> {
  const app = express();
  app.use((req, _res, next) => {
    (req as any).isAuthenticated = () => Boolean(role);
    (req as any).user = role ? { id: `fixture-${role}`, role } : undefined;
    (req as any).session = {};
    next();
  });
  app.use("/git-activity", gitActivityRouter);
  const server = app.listen(0, "127.0.0.1");
  return new Promise<Response>((resolveRequest, rejectRequest) => {
    server.once("listening", async () => {
      try {
        const address = server.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${address.port}/git-activity/period?hours=${hours}`, {
          headers: role ? { "x-test-role": role } : undefined,
        });
        resolveRequest(response);
      } catch (error) {
        rejectRequest(error);
      } finally {
        server.close();
      }
    });
    server.once("error", rejectRequest);
  });
}

describe("Git activity period contract", () => {
  it("pins all period pages to the live tip and ignores older legacy branch cache", async () => {
    resetGithubActivityCachesForTests();
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.REPLIT_CONNECTORS_HOSTNAME;
    const originalExecute = (db as any).execute;
    process.env.REPLIT_CONNECTORS_HOSTNAME = "fixture";
    (db as any).execute = async () => ({ rows: [] });
    let tip = "a".repeat(40);
    const references: string[] = [];
    const at = new Date(Date.now() - 120_000).toISOString();
    (globalThis as any).fetch = async (input: string) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/branches")) return jsonResponse([{
        name: reportingBranch, default: true,
        commit: { id: tip, short_id: tip.slice(0, 8), title: "Clerk authentication changes", author_name: "A", committed_date: at },
      }]);
      if (url.pathname.endsWith("/commits")) {
        if (!url.searchParams.has("since")) return jsonResponse([]);
        references.push(url.searchParams.get("ref_name")!);
        return jsonResponse([{ id: tip, short_id: tip.slice(0, 8), title: "Clerk authentication changes",
          author_name: "A", author_email: "a@example.com", created_at: at, parent_ids: [] }]);
      }
      return jsonResponse([]);
    };
    try {
      await getGithubBranches(500);
      tip = "b".repeat(40);
      const snapshot = await getGithubActivityPeriod(720);
      assert.equal(snapshot.branches[0].lastCommit?.shortSha, tip.slice(0, 8));
      assert.equal(snapshot.provenance?.tipSha, tip);
      assert.deepEqual(references, [tip]);
      assert.equal(snapshot.overview.periodCommitCount, 1);
      assert.equal(snapshot.heatmap.reduce((sum, day) => sum + day.count, 0), 1);
      assert.equal(snapshot.commits[0].sha, snapshot.graph[0].sha);
    } finally {
      globalThis.fetch = originalFetch;
      (db as any).execute = originalExecute;
      if (originalToken === undefined) delete process.env.REPLIT_CONNECTORS_HOSTNAME;
      else process.env.REPLIT_CONNECTORS_HOSTNAME = originalToken;
    }
  });
  it("accepts only the seven bounded ranges and keeps cache identity stable", () => {
    assert.deepEqual(ACTIVITY_PERIOD_HOURS, [1, 6, 12, 24, 48, 168, 720]);
    assert.equal(parseActivityPeriodHours("24"), 24);
    assert.equal(parseActivityPeriodHours(720), 720);
    assert.equal(parseActivityPeriodHours("2"), null);
    assert.equal(parseActivityPeriodHours("24.0"), null);
    assert.equal(parseActivityPeriodHours(true), null);
    assert.equal(parseActivityPeriodHours(" 24"), null);
    assert.equal(activityPeriodCacheKey(24), "git-activity:period:24");
    assert.equal(activityPeriodCacheKey(24), activityPeriodCacheKey(24));
    assert.doesNotMatch(activityPeriodCacheKey(24), /\d{4}-\d{2}-\d{2}/);
  });

  it("calculates UTC minute-aligned half-open boundaries", () => {
    const bounds = getActivityPeriodBounds(6, new Date("2026-04-05T12:34:56.789Z"));
    assert.deepEqual(bounds, {
      from: "2026-04-05T06:34:00.000Z",
      to: "2026-04-05T12:34:00.000Z",
      hours: 6,
    });
    assert.ok(new Date(bounds.from).getTime() < new Date(bounds.to).getTime());
  });

  it("uses selected hours for rates even when the UTC heatmap spans extra dates", () => {
    assert.equal(activityPeriodDays(720), 30);
    assert.equal(activityPeriodDays(1), 1 / 24);
  });

  it("parses local numstat headers with and without a trailing record separator", () => {
    const inWindow = "__C__abc\u001f2026-04-05T12:00:00.000Z\u001e\n7\t3\tsrc/app.ts\n";
    const currentFormat = "__C__def\u001f2026-04-05T13:00:00.000Z\n2\t1\tsrc/other.ts\n";
    const outsideWindow = "__C__old\u001f2026-04-04T12:00:00.000Z\u001e\n99\t99\told.ts\n";
    const totals = parseLocalNumstat(
      `${inWindow}${currentFormat}${outsideWindow}`,
      {
        from: "2026-04-05T00:00:00.000Z",
        to: "2026-04-06T00:00:00.000Z",
        hours: 24,
      },
    );
    assert.deepEqual(totals.get("abc"), { linesAdded: 7, linesRemoved: 3 });
    assert.deepEqual(totals.get("def"), { linesAdded: 2, linesRemoved: 1 });
    assert.equal(totals.has("old"), false);
  });

  it("keeps the platform-digest bounded GitHub reader complete across pages and rejects a cap", async () => {
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.REPLIT_CONNECTORS_HOSTNAME;
    const originalExecute = (db as any).execute;
    process.env.REPLIT_CONNECTORS_HOSTNAME = "behavior-test-token";
    (db as any).execute = async () => ({ rows: [] });
    const pageOne = [{
      id: "commit-page-1",
      short_id: "page-1",
      title: "First",
      author_name: "A",
      author_email: "a@example.com",
      created_at: "2026-04-05T12:00:00.000Z",
    }];
    const pageTwo = [{
      id: "commit-page-2",
      short_id: "page-2",
      title: "Second",
      author_name: "B",
      author_email: "b@example.com",
      created_at: "2026-04-05T13:00:00.000Z",
    }];
    (globalThis as any).fetch = async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const page = url.searchParams.get("page");
      if (url.pathname.endsWith("/commits") && url.searchParams.get("since")?.startsWith("2026")) {
        return page === "1" ? jsonResponse(pageOne, { "x-next-page": "2" }) : jsonResponse(pageTwo);
      }
      if (url.pathname.endsWith("/commits")) {
        return jsonResponse(pageOne, { "x-next-page": "201" });
      }
      return jsonResponse([]);
    };
    try {
      const commits = await getGithubCommitsBetween(
        "2026-04-05T00:00:00.000Z",
        "2026-04-06T00:00:00.000Z",
      );
      assert.deepEqual(commits.map((commit) => commit.sha), ["commit-page-1", "commit-page-2"]);
      await assert.rejects(
        getGithubCommitsBetween("2027-04-05T00:00:00.000Z", "2027-04-06T00:00:00.000Z"),
        /exceeded the 200-page activity cap/,
      );
    } finally {
      await new Promise((resolveSave) => setTimeout(resolveSave, 0));
      (db as any).execute = originalExecute;
      globalThis.fetch = originalFetch;
      if (originalToken === undefined) delete process.env.REPLIT_CONNECTORS_HOSTNAME;
      else process.env.REPLIT_CONNECTORS_HOSTNAME = originalToken;
    }
  });

  it("marks a period response incomplete when a later commit page fails", async () => {
    resetGithubActivityCachesForTests();
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.REPLIT_CONNECTORS_HOSTNAME;
    const originalExecute = (db as any).execute;
    process.env.REPLIT_CONNECTORS_HOSTNAME = "behavior-test-token";
    (db as any).execute = async () => ({ rows: [] });
    const commit = {
      id: "partial-commit",
      short_id: "partial",
      title: "Partial history",
      author_name: "A",
      author_email: "a@example.com",
      created_at: new Date(Date.now() - 120_000).toISOString(),
      stats: { additions: 1, deletions: 1 },
    };
    (globalThis as any).fetch = async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname.endsWith("/commits") && url.searchParams.get("since")) {
        if (url.searchParams.get("page") === "2") {
          return new Response("page failed", { status: 503, statusText: "Unavailable" });
        }
        return jsonResponse([commit], { "x-next-page": "2" });
      }
      if (url.pathname.endsWith("/commits")) return jsonResponse([]);
      if (url.pathname.endsWith("/branches")) return jsonResponse([]);
      if (url.pathname.endsWith("/tags")) return jsonResponse([]);
      return jsonResponse([]);
    };
    try {
      const snapshot = await getGithubActivityPeriod(48);
      assert.equal(snapshot.commits.length, 1);
      assert.equal(snapshot.incomplete, true);
      assert.match(snapshot.errors.join("; "), /page 2 failed/);
    } finally {
      globalThis.fetch = originalFetch;
      (db as any).execute = originalExecute;
      if (originalToken === undefined) delete process.env.REPLIT_CONNECTORS_HOSTNAME;
      else process.env.REPLIT_CONNECTORS_HOSTNAME = originalToken;
    }
  });

  it("preserves tag and release timestamp provenance without treating tagger time as a release event", async () => {
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.REPLIT_CONNECTORS_HOSTNAME;
    const originalExecute = (db as any).execute;
    process.env.REPLIT_CONNECTORS_HOSTNAME = "behavior-test-token";
    (db as any).execute = async () => ({ rows: [] });
    const commits = [{
      id: "tag-created",
      short_id: "created",
      title: "Created tag target",
      author_name: "A",
      author_email: "a@example.com",
      created_at: "2026-04-05T01:00:00.000Z",
    }, {
      id: "release-only",
      short_id: "release",
      title: "Release target",
      author_name: "B",
      author_email: "b@example.com",
      created_at: "2026-04-05T02:00:00.000Z",
    }, {
      id: "tagger-only",
      short_id: "tagger",
      title: "Annotated tag target",
      author_name: "C",
      author_email: "c@example.com",
      created_at: "2026-04-05T03:00:00.000Z",
    }, {
      id: "root-created-only",
      short_id: "root",
      title: "Root-created tag target",
      author_name: "D",
      author_email: "d@example.com",
      created_at: "2026-04-05T03:30:00.000Z",
    }];
    const tags = [{
      name: "v-created",
      created_at: "2026-04-05T04:00:00.000Z",
      release: { released_at: "2026-04-05T05:00:00.000Z" },
      commit: { ...commits[0] },
    }, {
      name: "v-release",
      release: { released_at: "2026-04-05T06:00:00.000Z" },
      commit: { ...commits[1] },
    }, {
      name: "v-tagger",
      taggerdate: "2026-04-05T07:00:00.000Z",
      commit: { ...commits[2] },
    }, {
      name: "v-root-created",
      created_at: "2026-04-05T08:00:00.000Z",
      commit: { ...commits[3] },
    }];
    (globalThis as any).fetch = async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname.endsWith("/tags")) return jsonResponse(tags);
      if (url.pathname.endsWith("/commits")) return jsonResponse(commits);
      return jsonResponse([]);
    };
    try {
      const deployments = await getGithubDeploymentsBetween(
        "2026-04-05T00:00:00.000Z",
        "2026-04-06T00:00:00.000Z",
      );
      const byTag = new Map(deployments.map((deployment) => [deployment.tag, deployment]));
      assert.deepEqual(byTag.get("v-created"), {
        sha: "tag-created",
        shortSha: "created",
        subject: "Created tag target",
        authorName: "A",
        date: "2026-04-05T05:00:00.000Z",
        tag: "v-created",
        source: "tag",
        eventDate: "2026-04-05T05:00:00.000Z",
        commitDate: "2026-04-05T01:00:00.000Z",
        tagDate: "2026-04-05T04:00:00.000Z",
        timestampSource: "event",
        inferred: true,
      });
      assert.equal(byTag.get("v-release")?.date, "2026-04-05T06:00:00.000Z");
      assert.equal(byTag.get("v-release")?.eventDate, "2026-04-05T06:00:00.000Z");
      assert.equal(byTag.get("v-tagger")?.date, "2026-04-05T07:00:00.000Z");
      assert.equal(byTag.get("v-tagger")?.eventDate, null);
      assert.equal(byTag.get("v-tagger")?.timestampSource, "tag");
      assert.equal(byTag.get("v-root-created")?.date, "2026-04-05T08:00:00.000Z");
      assert.equal(byTag.get("v-root-created")?.eventDate, null);
      assert.equal(byTag.get("v-root-created")?.tagDate, "2026-04-05T08:00:00.000Z");
      assert.equal(byTag.get("v-root-created")?.timestampSource, "tag");
    } finally {
      await new Promise((resolveSave) => setTimeout(resolveSave, 0));
      (db as any).execute = originalExecute;
      globalThis.fetch = originalFetch;
      if (originalToken === undefined) delete process.env.REPLIT_CONNECTORS_HOSTNAME;
      else process.env.REPLIT_CONNECTORS_HOSTNAME = originalToken;
    }
  });

  it("uses GitHub statistics for repository totals and falls back locally only on a cold core failure", async () => {
    resetGithubActivityCachesForTests();
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.REPLIT_CONNECTORS_HOSTNAME;
    const originalNow = Date.now;
    const originalExecute = (db as any).execute;
    process.env.REPLIT_CONNECTORS_HOSTNAME = "behavior-test-token";
    (db as any).execute = async () => ({ rows: [] });
    const realNow = originalNow();
    // Isolate the repository-wide count cache from earlier period fixtures.
    Date.now = () => realNow + 6 * 60_000;
    const commitDate = new Date(realNow - 120_000).toISOString();
    const commit = {
      id: "period-commit",
      short_id: "period",
      title: "Period commit",
      author_name: "Period author",
      author_email: "period@example.com",
      created_at: commitDate,
      parent_ids: [],
      stats: { additions: 11, deletions: 4 },
    };
    const branch = {
      name: reportingBranch,
      default: true,
      commit: {
        id: commit.id,
        short_id: commit.short_id,
        title: commit.title,
        author_name: commit.author_name,
        committed_date: commit.created_at,
      },
    };
    let failCore = false;
    (globalThis as any).fetch = async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (failCore && (url.hostname === "github.fixture")) {
        throw new Error("GitHub core unavailable");
      }
      if (!(url.hostname === "github.fixture")) return originalFetch(input);
      if (url.pathname.endsWith("/commits")) {
        const since = url.searchParams.get("since");
        const page = url.searchParams.get("page");
        // The bounded period reader is complete, while the repository-wide
        // detailed reader is deliberately capped and must use statistics.
        if (since) return jsonResponse([commit]);
        if (page === "1") return jsonResponse([commit], { "x-next-page": "201" });
        return jsonResponse([]);
      }
      if (url.pathname.endsWith("/branches")) return jsonResponse([branch]);
      if (url.pathname.endsWith("/tags")) return jsonResponse([]);
      return jsonResponse({ statistics: { commit_count: 42 } });
    };
    try {
      const snapshot = await getGithubActivityPeriod(720);
      assert.equal(snapshot.overview.repositoryTotalCommits, 42);
      assert.equal(snapshot.overview.periodCommitCount, 1);
      assert.equal(snapshot.incomplete, false);

      failCore = true;
      const coldFailure = await requestWithRole("admin", "168");
      const coldBody = await coldFailure.json() as any;
      assert.equal(coldFailure.status, 200);
      assert.equal(coldBody.source, "local");
      assert.equal(coldBody.incomplete, true);
      assert.match(coldBody.error, /GitHub/);
    } finally {
      Date.now = originalNow;
      globalThis.fetch = originalFetch;
      (db as any).execute = originalExecute;
      if (originalToken === undefined) delete process.env.REPLIT_CONNECTORS_HOSTNAME;
      else process.env.REPLIT_CONNECTORS_HOSTNAME = originalToken;
    }
  });

  it("serves the last-good period snapshot stale while a warm refresh fails", async () => {
    resetGithubActivityCachesForTests();
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.REPLIT_CONNECTORS_HOSTNAME;
    const originalNow = Date.now;
    const originalExecute = (db as any).execute;
    process.env.REPLIT_CONNECTORS_HOSTNAME = "behavior-test-token";
    (db as any).execute = async () => ({ rows: [] });
    const realNow = originalNow();
    let fakeNow = realNow;
    const commitDate = new Date(realNow - 120_000).toISOString();
    const commit = {
      id: "warm-commit",
      short_id: "warm",
      title: "Warm commit",
      author_name: "Warm author",
      author_email: "warm@example.com",
      created_at: commitDate,
      parent_ids: [],
      stats: { additions: 3, deletions: 1 },
    };
    const branch = {
      name: reportingBranch,
      default: true,
      commit: {
        id: commit.id,
        short_id: commit.short_id,
        title: commit.title,
        author_name: commit.author_name,
        committed_date: commit.created_at,
      },
    };
    let failCore = false;
    Date.now = () => fakeNow;
    (globalThis as any).fetch = async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (failCore) throw new Error("GitHub refresh unavailable");
      if (url.pathname.endsWith("/commits")) {
        const since = url.searchParams.get("since");
        return since ? jsonResponse([commit]) : jsonResponse([commit]);
      }
      if (url.pathname.endsWith("/branches")) return jsonResponse([branch]);
      if (url.pathname.endsWith("/tags")) return jsonResponse([]);
      return jsonResponse([]);
    };
    try {
      const first = await getGithubActivityPeriod(6);
      assert.equal(first.incomplete, false);
      assert.equal(first.overview.totalCommits, 1);

      // Explicit refresh must bypass a fresh cache and surface the failure
      // immediately, even when generatedAt is still inside the TTL.
      failCore = true;
      const failedFresh = await getGithubActivityPeriod(6, true);
      assert.equal(failedFresh.stale, true);
      assert.equal(failedFresh.incomplete, true);
      assert.equal(failedFresh.period.to, first.period.to);
      assert.equal(failedFresh.generatedAt, first.generatedAt);

      fakeNow = realNow + 6 * 60_000;
      failCore = true;
      const staleResponse = await getGithubActivityPeriod(6);
      assert.equal(staleResponse.stale, true);
      assert.equal(staleResponse.overview.totalCommits, 1);
      await new Promise((resolveRefresh) => setTimeout(resolveRefresh, 10));
      const retained = await getGithubActivityPeriod(6);
      assert.equal(retained.stale, true);
      assert.equal(retained.incomplete, true);
      assert.equal(retained.overview.totalCommits, 1);
      assert.match(retained.error || "", /GitHub refresh unavailable/);
      assert.equal(retained.status.stale, true);

      // A deployment restart with a persisted successful snapshot must still
      // attempt the provider and disclose a 401, not return a fresh-looking hit.
      resetGithubActivityCachesForTests();
      (db as any).execute = async () => ({ rows: [{ payload: JSON.stringify(first) }] });
      (globalThis as any).fetch = async () => new Response("Unauthorized", { status: 401 });
      const persisted = await getGithubActivityPeriod(6);
      assert.equal(persisted.stale, true);
      assert.equal(persisted.incomplete, true);
      assert.equal(persisted.generatedAt, first.generatedAt);
      assert.match(persisted.error || "", /401/);
    } finally {
      Date.now = originalNow;
      globalThis.fetch = originalFetch;
      (db as any).execute = originalExecute;
      if (originalToken === undefined) delete process.env.REPLIT_CONNECTORS_HOSTNAME;
      else process.env.REPLIT_CONNECTORS_HOSTNAME = originalToken;
    }
  });

  it("keeps the period endpoint under the existing admin mount", () => {
    const routes = readFileSync(resolve(root, "server/routes-git-activity.ts"), "utf8");
    const registrations = readFileSync(resolve(root, "server/routes.ts"), "utf8");
    assert.match(routes, /gitActivityRouter\.use\(requireAdmin\)/);
    assert.match(routes, /gitActivityRouter\.get\("\/period"/);
    assert.match(routes, /getGithubActivityPeriod/);
    assert.match(routes, /getLocalActivityPeriod/);
    assert.match(registrations, /app\.use\("\/api\/admin\/git-activity", gitActivityRouter\)/);
  });

  it("exposes status and timestamp provenance in the shared response", () => {
    const contract = readFileSync(resolve(root, "shared/git-activity-period.ts"), "utf8");
    assert.match(contract, /stale: boolean/);
    assert.match(contract, /incomplete: boolean/);
    assert.match(contract, /error: string \| null/);
    assert.match(contract, /status: ActivityStatus/);
    assert.match(contract, /timestampSource/);
    assert.match(contract, /commitDate/);
    assert.match(contract, /tagDate/);
  });

  it("keeps the period route restricted to Admin and Owner roles", async () => {
    const app = express();
    app.use((req, _res, next) => {
      const role = req.header("x-test-role");
      (req as any).isAuthenticated = () => Boolean(role);
      (req as any).user = role ? { id: `fixture-${role}`, role } : undefined;
      (req as any).session = {};
      next();
    });
    app.use("/git-activity", gitActivityRouter);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolveListen) => server.once("listening", resolveListen));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/git-activity/period?hours=2`;
    try {
      for (const role of [undefined, "user", "tester", "agent", "partner"]) {
        const response = await fetch(baseUrl, {
          headers: role ? { "x-test-role": role } : undefined,
        });
        assert.equal(response.status, 403, `${role ?? "anonymous"} must not read repository activity`);
      }
      for (const role of ["admin", "owner"]) {
        const response = await fetch(baseUrl, { headers: { "x-test-role": role } });
        assert.equal(response.status, 400, `${role} should pass auth and reach period validation`);
      }
    } finally {
      await new Promise<void>((resolveClose, reject) => {
        server.close((error) => error ? reject(error) : resolveClose());
      });
    }
  });
});