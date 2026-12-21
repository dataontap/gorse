import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LanguageProvider } from "../client/src/components/LanguageProvider";
import {
  CodeDeploymentsView,
  GIT_ACTIVITY_PERIOD_API,
  gitActivityPeriodQueryKey,
  type GitActivityPeriodSnapshot,
} from "../client/src/components/code-deployments-view";
import { DeveloperReadme } from "../client/src/components/developer-readme";
import { MarkdownRenderer } from "../client/src/components/markdown-renderer";

function snapshot(hours: GitActivityPeriodSnapshot["period"]["hours"], overrides: Partial<GitActivityPeriodSnapshot> = {}): GitActivityPeriodSnapshot {
  const to = "2026-04-05T12:34:00.000Z";
  const from = new Date(new Date(to).getTime() - hours * 60 * 60 * 1000).toISOString();
  const status = {
    stale: false,
    incomplete: false,
    error: null,
    errors: [],
  };
  return {
    period: { from, to, hours },
    overview: {
      totalCommits: hours === 24 ? 2 : 9,
      commitsThisWeek: hours === 24 ? 2 : 9,
      commitsToday: 1,
      activeContributorsThisWeek: 1,
      averageCommitsPerDay: hours === 24 ? 2 : 0.3,
      longestStreakDays: 1,
      currentStreakDays: 1,
      totalBranches: 3,
      totalTags: 1,
      linesOfCode: null,
      trackedFiles: 14,
      generatedAt: "2026-04-05T12:34:00.000Z",
      periodCommitCount: hours === 24 ? 2 : 9,
      periodContributorCount: 1,
      periodAverageCommitsPerDay: hours === 24 ? 2 : 0.3,
      repositoryTotalCommits: 40,
      repositoryTotalBranches: 3,
      repositoryTotalTags: 1,
      branch: "main",
    },
    commits: [],
    heatmap: [],
    contributors: [],
    branches: [],
    deployments: [],
    graph: [],
    source: "gitlab",
    repoUrl: "https://gitlab.com/oxio/brandvno/oxiotaas",
    generatedAt: "2026-04-05T12:34:00.000Z",
    ...status,
    status,
    ...overrides,
  };
}

function renderView(
  hours: GitActivityPeriodSnapshot["period"]["hours"] | undefined,
  options: { authorized?: boolean; data?: GitActivityPeriodSnapshot } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const data = options.data || snapshot(hours || 24);
  if (options.authorized !== false) {
    if (hours === undefined) {
      client.setQueryData(["/api/admin/git-activity/overview"], data.overview);
      client.setQueryData(["/api/admin/git-activity/commits"], data.commits);
      client.setQueryData(["/api/admin/git-activity/heatmap"], data.heatmap);
      client.setQueryData(["/api/admin/git-activity/contributors"], data.contributors);
      client.setQueryData(["/api/admin/git-activity/branches"], data.branches);
      client.setQueryData(["/api/admin/git-activity/deployments"], data.deployments);
      client.setQueryData(["/api/admin/git-activity/graph"], data.graph);
    } else {
      client.setQueryData(gitActivityPeriodQueryKey(hours), data);
    }
  }
  return {
    client,
    html: renderToStaticMarkup(
      React.createElement(
        LanguageProvider,
        null,
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(CodeDeploymentsView, {
            ...(hours === undefined ? {} : { periodHours: hours }),
            authorized: options.authorized !== false,
          }),
        ),
      ),
    ),
  };
}

describe("rendered code and deployments dashboards", () => {
  it("distinguishes an unverified empty source from a matched empty period", () => {
    const unverified = renderView(720).html;
    assert.match(unverified, /authoritative history coverage is not verified/);
    assert.match(unverified, /Synchronization: unverified/);
    const data = snapshot(720, {
      provenance: { branch: "main", tipSha: "a".repeat(40), expectedSha: "a".repeat(40),
        fetchedAt: "2026-04-05T12:34:00.000Z", synchronization: "matched", message: "Matches build" },
    });
    const matched = renderView(720, { data }).html;
    assert.doesNotMatch(matched, /authoritative history coverage is not verified/);
    assert.match(matched, /Source tip:/);
    assert.match(matched, /refresh-git-activity/);
    const incomplete = renderView(720, { data: { ...data, incomplete: true } }).html;
    assert.match(incomplete, /authoritative history coverage is not verified/);
  });

  it("shows the reporting tip date separately from the newest branch", () => {
    const branch = (name: string, date: string) => ({name, isRemote:true, isCurrent:name==='main', ahead:0, behind:0,
      lastCommit:{shortSha:'1234abcd',subject:'Update plan wizard',authorName:'Developer',date}});
    const data = snapshot(720, {
      branches: [branch('backup/old','2026-01-02T10:00:00Z'),branch('main','2026-03-01T10:00:00Z'),branch('feature/wizard','2026-04-02T10:00:00Z')],
      provenance: {branch:'main',tipSha:'b'.repeat(40),expectedSha:'a'.repeat(40),synchronization:'different',fetchedAt:'2026-04-05T12:34:00Z',message:'Different revisions'},
    });
    const {html} = renderView(720,{data});
    assert.match(html,/branch-feature\/wizard/);
    assert.doesNotMatch(html,/branch-backup\/old|branch-main/);
    assert.match(html,/Show all 3 branches/);
    assert.match(html,/does not sync missing commits/);
    assert.ok(html.includes(new Date('2026-03-01T10:00:00Z').toLocaleString()));
  });
  it("keeps long branch names, SHAs and commit details usable in stacked mobile rows", () => {
    const name = `feature/${"long-authentication-branch-".repeat(8)}`;
    const subject = "Preserve Clerk account admission and app-context isolation";
    const data = snapshot(720, { branches: [{
      name, isRemote: true, isCurrent: true, ahead: 0, behind: 0,
      lastCommit: { shortSha: "1234abcd", subject, authorName: "Author", date: "2026-04-05T12:00:00.000Z" },
    }] });
    const { html } = renderView(720, { data });
    assert.match(html, /data-testid="branch-details"/);
    assert.match(html, /break-all text-sm font-medium/);
    assert.match(html, /sm:grid-cols-\[minmax\(0,1fr\)_minmax\(0,2fr\)\]/);
    assert.ok(html.includes(name));
    assert.ok(html.includes(subject));
    assert.ok(html.includes("1234abcd"));
  });
  it("preserves README markdown tables and inline code", () => {
    const html = renderToStaticMarkup(
      React.createElement(MarkdownRenderer, {
        content: [
          "| Endpoint | Method |",
          "| --- | --- |",
          "| `/api/health` | **GET** |",
          "| `/api/users` | POST |",
        ].join("\n"),
      }),
    );
    assert.match(html, /<table/);
    assert.match(html, /<th[^>]*>Endpoint<\/th>/);
    assert.match(html, /<code[^>]*>\/api\/health<\/code>/);
    assert.match(html, /<td[^>]*>POST<\/td>/);
  });

  it("keeps Developers' default period presentation without a README", () => {
    const { client, html } = renderView(undefined);
    assert.doesNotMatch(html, /Selected activity window:/);
    assert.doesNotMatch(html, /README spotlight/);
    assert.doesNotMatch(html, /View full README/);
    assert.match(html, /Total commits/);
    assert.match(html, /12-week heatmap/);
    assert.match(html, /Commits per day \(last 30 days\)/);
    assert.match(html, /Recent deploys derived from git tags/);
    assert.match(html, /No deployments found yet/);
    assert.doesNotMatch(html, /Commits \(repository-wide\)/);
    for (const endpoint of [
      "overview",
      "commits",
      "heatmap",
      "contributors",
      "branches",
      "deployments",
      "graph",
    ]) {
      assert.ok(client.getQueryData([`/api/admin/git-activity/${endpoint}`]));
    }
    assert.equal(client.getQueryData(gitActivityPeriodQueryKey(720)), undefined);
  });

  it("renders the About README preview and full-document control", () => {
    const client = new QueryClient();
    client.setQueryData(["/api/admin/git-activity/readme"], { content: "# Current platform guide" });
    const html = renderToStaticMarkup(React.createElement(LanguageProvider, null,
      React.createElement(QueryClientProvider, { client }, React.createElement(DeveloperReadme))));
    assert.match(html, /TaaS platform README/);
    assert.match(html, /Current platform guide/);
    assert.match(html, /View full README/);
  });

  it("keeps the README separate from period reporting", () => {
    const destination = renderView(24);
    assert.match(destination.html, /Selected activity window: 24h/);
    assert.match(destination.html, /Commits \(24h\)/);
    assert.match(destination.html, /Engineering activity is shown as aligned operational context only/);
    assert.doesNotMatch(destination.html, /README spotlight/);
    assert.match(destination.html, /data-testid="stat-commits-period"[\s\S]*?>2<\/div>/);
  });

  it("keeps range identities isolated when switching intervals", () => {
    const short = renderView(24);
    const long = renderView(720);
    assert.notDeepEqual(gitActivityPeriodQueryKey(24), gitActivityPeriodQueryKey(720));
    assert.equal(short.client.getQueryData(gitActivityPeriodQueryKey(24))?.period.hours, 24);
    assert.equal(short.client.getQueryData(gitActivityPeriodQueryKey(720)), undefined);
    assert.equal(short.client.getQueryState(["/api/admin/git-activity/overview"]), undefined);
    assert.match(short.html, /Selected activity window: 24h/);
    assert.match(long.html, /Selected activity window: 30d/);
    assert.match(short.html, /data-testid="stat-commits-period"[\s\S]*?>2<\/div>/);
    assert.match(long.html, /data-testid="stat-commits-period"[\s\S]*?>9<\/div>/);
  });

  it("does not render or query repository activity for unauthorized viewers", () => {
    const { client, html } = renderView(24, { authorized: false });
    assert.doesNotMatch(html, /code-deployments-view/);
    const queryState = client.getQueryState(gitActivityPeriodQueryKey(24));
    assert.equal(queryState?.fetchStatus, "idle");
    assert.equal(queryState?.data, undefined);
    assert.equal(GIT_ACTIVITY_PERIOD_API, "/api/admin/git-activity/period");
  });

  it("does not create legacy endpoint queries for unauthorized Developers viewers", () => {
    const { client, html } = renderView(undefined, { authorized: false });
    assert.doesNotMatch(html, /tab-code-deployments-content/);
    for (const endpoint of [
      "overview",
      "commits",
      "heatmap",
      "contributors",
      "branches",
      "deployments",
      "graph",
    ]) {
      assert.equal(client.getQueryState([`/api/admin/git-activity/${endpoint}`]), undefined);
    }
  });

  it("distinguishes an empty interval, stale/incomplete history, and inferred timestamps", () => {
    const data = snapshot(1, {
      stale: true,
      incomplete: true,
      error: "provider pagination capped",
      errors: ["provider pagination capped"],
      status: {
        stale: true,
        incomplete: true,
        error: "provider pagination capped",
        errors: ["provider pagination capped"],
      },
      deployments: [
        {
          sha: "abc123",
          shortSha: "abc123",
          subject: "Published your App",
          authorName: "Release bot",
          date: "2026-04-05T12:00:00.000Z",
          tag: null,
          source: "commit",
          inferred: true,
          timestampSource: "commit",
        },
      ],
    });
    const { html } = renderView(1, { data });
    assert.match(html, /stale snapshot/);
    assert.match(html, /incomplete history/);
    assert.match(html, /inferred event/);
    assert.match(html, /commit timestamp \(not verified runtime deployment time\)/);
    assert.match(html, /provider pagination capped/);
    assert.match(html, /Temporal proximity does not establish/);
  });
});
it("expands and collapses branches newest first without reordering the snapshot", async () => {
  const { JSDOM } = await import("jsdom");
  const { CodeActivityBranches } = await import("../client/src/components/code-activity-branches");
  const dom = new JSDOM('<div id="root"></div>');
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  const { createRoot } = await import("react-dom/client");
  const el = dom.window.document.getElementById('root')!;
  const root = createRoot(el);
  const branches = ['unknown', 'older', 'latest'].map((name, i) => ({
    name, isRemote: true, isCurrent: false, ahead: 0, behind: 0,
    lastCommit: i ? {shortSha:'1234abcd', subject:'Change', authorName:'Developer', date:`2026-04-0${i}T12:00:00Z`} : null,
  }));
  try {
    await React.act(async () => root.render(React.createElement(CodeActivityBranches, { branches })));
    const rows = () => Array.from(el.querySelectorAll('[data-testid="branch-details"] > div')).map(row => row.getAttribute('data-testid'));
    assert.deepEqual(rows(), ['branch-latest']);
    await React.act(async () => el.querySelector('button')!.click());
    assert.deepEqual(rows(), ['branch-latest','branch-older','branch-unknown']);
    await React.act(async () => el.querySelector('button')!.click());
    assert.deepEqual(rows(), ['branch-latest']);
    assert.equal(branches[0].name, 'unknown');
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else Reflect.deleteProperty(globalThis,key);
    }
  }
});
