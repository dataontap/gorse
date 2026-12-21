import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

const brandId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const cohortId = "33333333-3333-4333-8333-333333333333";
const snapshotId = "44444444-4444-4444-8444-444444444444";

// Install jsdom before importing React DOM and the page: Radix and React DOM
// detect browser capabilities while their modules are evaluated.
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: `http://localhost/admin/boss-diagnostics?mode=global&environment=staging&brandId=${brandId}`,
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  DocumentFragment: dom.window.DocumentFragment,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  PopStateEvent: dom.window.PopStateEvent,
  location: dom.window.location,
  history: dom.window.history,
  addEventListener: dom.window.addEventListener.bind(dom.window),
  removeEventListener: dom.window.removeEventListener.bind(dom.window),
  dispatchEvent: dom.window.dispatchEvent.bind(dom.window),
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
});
(dom.window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
(dom.window as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { default: AdminBossDiagnostics } = await import("../client/src/pages/admin-boss-diagnostics");

type FetchHandler = (url: URL) => Promise<Response>;

const optionsFor = (owner = true) => ({
  globalContexts: [
    { brandId, brandName: "Authorized staging brand", environment: "staging" },
    { brandId, brandName: "Authorized production brand", environment: "production" },
  ],
  projects: owner ? [{ id: projectId, name: "Migration Alpha", brandId, environment: "staging" }] : [],
  projectSelection: owner ? "available_to_owner" : "unavailable_to_effective_role",
  authority: "read_only",
});

const response = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), {
  status: 200,
  headers: { "content-type": "application/json" },
}));

function globalEvidence(environment: string, role: "owner" | "admin" = "owner") {
  return {
    generatedAt: "2026-04-14T12:00:00.000Z",
    scope: { mode: "global", environment, brandId, brandName: `Authorized ${environment} brand`, role, isOwner: role === "owner" },
    sharedIntegration: [{
      scope: { environment, brandId },
      state: "unknown",
      summary: `${environment} only integration observation`,
      provenance: { source: "boss_brand_configuration", observedAt: null, freshnessSeconds: null, coverage: null, reason: "configuration_is_not_network_health_evidence" },
    }],
    migration: { state: "unavailable", reason: "select_an_owner_authorized_immutable_cohort_snapshot" },
    issues: [],
    nextIssueCursor: null,
  };
}

function cohortEvidence(cursor = 0) {
  return {
    generatedAt: "2026-04-14T12:00:00.000Z",
    scope: { mode: "cohort", role: "owner", isOwner: true, environment: "staging", brandId, brandName: "Authorized staging brand" },
    project: { id: projectId, name: "Migration Alpha", brandId, environment: "staging" },
    // This intentionally models an older summary shape that supplied a
    // misleading zero `issueCount` with no completed membership denominator.
    // The mounted card must keep that value visibly unknown.
    cohorts: [{
      cohortId, cohortName: "Cohort A", snapshotId, snapshotVersion: 2,
      memberCount: null, issueCount: 0, blockedCount: null, unknownCount: null, status: "unknown",
      provenance: { source: "migration_immutable_membership", observedAt: "2026-04-14T11:00:00.000Z", freshnessSeconds: 3600, coverage: { numerator: null, denominator: null }, reason: "membership_materialization_incomplete" },
      snapshots: [
        { id: "55555555-5555-4555-8555-555555555555", version: 1, memberCount: 10 },
        { id: snapshotId, version: 2, memberCount: 10 },
      ],
    }],
    cohort: {
      cohortId, cohortName: "Cohort A", snapshotId, snapshotVersion: 2,
      blockedCount: null, unknownCount: null, status: "unknown",
      provenance: { source: "migration_immutable_membership", observedAt: "2026-04-14T11:00:00.000Z", freshnessSeconds: 3600, coverage: { numerator: null, denominator: null }, reason: "membership_materialization_incomplete" },
    },
    migration: {
      state: "unknown",
      reason: "membership_materialization_incomplete",
      memberTelemetry: "unavailable_without_verified_member_correlation",
      observability: {
        state: "unavailable",
        provenance: { source: "observability_evidence_snapshot", observedAt: null, freshnessSeconds: null, coverage: null, reason: "verified_observability_evidence_unavailable" },
        evidence: [{
          metricId: "safe_coverage",
          value: null,
          unit: "members",
          state: "unknown",
          provenance: { source: "observability_evidence_snapshot", observedAt: null, freshnessSeconds: null, coverage: null, reason: "metric_not_complete_measured_evidence" },
        }],
      },
      categories: ["membership_eligibility"],
      stages: ["membership"],
      components: ["immutable_cohort"],
      issuePage: { page: Math.floor(cursor / 25) + 1, pageSize: 25, hasNext: cursor === 0 },
    },
    issues: [{
      id: "issue_aaaaaaaaaaaaaaaaaaaaaaaa",
      category: "membership_eligibility", stage: "membership", component: "immutable_cohort",
      title: `Issue page ${cursor / 25 + 1}`, severity: "unknown",
      safeCorrelationReference: "cohort_issue_aaaaaaaaaaaaaaaaaaaaaaaa",
      provenance: { source: "migration_immutable_membership", observedAt: null, freshnessSeconds: null, coverage: { numerator: null, denominator: null }, reason: "membership_materialization_incomplete" },
    }],
    nextIssueCursor: cursor === 0 ? 25 : null,
  };
}

function projectEvidence() {
  return {
    generatedAt: "2026-04-14T12:00:00.000Z",
    scope: { mode: "project", role: "owner", isOwner: true, environment: "staging", brandId, brandName: "Authorized staging brand" },
    project: { id: projectId, name: "Migration Alpha", brandId, environment: "staging" },
    sharedIntegration: [],
    migration: { state: "unavailable", reason: "select_an_immutable_cohort_snapshot", memberTelemetry: "unavailable_without_verified_member_correlation" },
    cohorts: [],
    issues: [],
    nextIssueCursor: null,
  };
}

async function flush() {
  // React Query schedules notification work after the response promise, and
  // Radix has a follow-up layout pass. Drain several event-loop turns so this
  // remains a mounted interaction test rather than timing-sensitive SSR.
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

async function mount(url: string, handler: FetchHandler) {
  dom.reconfigure({ url });
  const requests: URL[] = [];
  const fetch = (input: string | URL | Request) => {
    const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, dom.window.location.origin);
    requests.push(requestUrl);
    return handler(requestUrl);
  };
  Object.assign(globalThis, { fetch });
  Object.assign(dom.window, { fetch });
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  const root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, gcTime: Infinity } },
  });
  await act(async () => {
    root.render(React.createElement(QueryClientProvider, { client }, React.createElement(AdminBossDiagnostics)));
  });
  // The first act commits the tree. Query effects are then scheduled, so
  // drain them in a second act rather than waiting before the commit exists.
  for (let pass = 0; pass < 3; pass += 1) await act(flush);
  return {
    container,
    requests,
    async unmount() {
      await act(async () => { root.unmount(); });
      client.clear();
    },
  };
}

function navigate(url: string) {
  window.history.pushState(null, "", url);
  window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
}

async function browserAction(action: () => void) {
  await act(async () => { action(); });
  for (let pass = 0; pass < 2; pass += 1) await act(flush);
}

describe("BOSS diagnostics mounted UI", { concurrency: false }, () => {
  it("keeps an incomplete project URL visible without substituting a global diagnostics request", async () => {
    const view = await mount(
      "http://localhost/admin/boss-diagnostics?mode=project&issueCursor=25&issueLimit=25",
      async (url) => url.pathname.endsWith("/options") ? response(optionsFor()) : response(globalEvidence("staging")),
    );
    try {
      assert.match(view.container.textContent ?? "", /Incomplete diagnostic scope/);
      assert.match(view.container.textContent ?? "", /No Global evidence has been substituted/);
      assert.equal(view.requests.some((request) => request.pathname.endsWith("/diagnostics")), false);
      assert.equal(new URL(window.location.href).searchParams.get("mode"), "project");
    } finally {
      await view.unmount();
    }
  });

  it("rejects unknown modes, unknown parameters, and partial global context without an automatic landing request", async () => {
    const cases = [
      "mode=not-a-mode",
      `mode=global&environment=staging&unexpected=value`,
      "mode=global&environment=staging",
    ];
    for (const query of cases) {
      const view = await mount(
        `http://localhost/admin/boss-diagnostics?${query}`,
        async (url) => url.pathname.endsWith("/options") ? response(optionsFor()) : response(globalEvidence("staging")),
      );
      try {
        assert.match(view.container.textContent ?? "", /Incomplete diagnostic scope/);
        assert.equal(view.requests.some((request) => request.pathname.endsWith("/diagnostics")), false);
        assert.equal(new URL(window.location.href).search, `?${query}`);
      } finally {
        await view.unmount();
      }
    }
  });

  it("preserves a validated observation window when an owner switches from Global to a project", async () => {
    const from = "2026-04-01T00:00:00.000Z";
    const to = "2026-04-02T00:00:00.000Z";
    const view = await mount(
      `http://localhost/admin/boss-diagnostics?mode=global&environment=staging&brandId=${brandId}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      async (url) => {
        if (url.pathname.endsWith("/options")) return response(optionsFor());
        return url.searchParams.get("mode") === "project" ? response(projectEvidence()) : response(globalEvidence("staging"));
      },
    );
    try {
      const projectButton = view.container.querySelector('[data-testid="button-diagnostics-migration"]') as HTMLButtonElement | null;
      assert.ok(projectButton);
      await browserAction(() => projectButton.click());
      const projectRequest = view.requests.filter((request) => request.pathname.endsWith("/diagnostics")).at(-1);
      assert.equal(projectRequest?.searchParams.get("mode"), "project");
      assert.equal(projectRequest?.searchParams.get("projectId"), projectId);
      assert.equal(projectRequest?.searchParams.get("from"), from);
      assert.equal(projectRequest?.searchParams.get("to"), to);
    } finally {
      await view.unmount();
    }
  });

  it("renders evidence status and state together and does not classify unhealthy/unavailable as healthy", async () => {
    for (const [status, className] of [
      ["stale", "border-amber-300"],
      ["degraded", "border-amber-300"],
      ["unhealthy", "border-red-300"],
      ["unavailable", "border-red-300"],
    ]) {
      const view = await mount(
        `http://localhost/admin/boss-diagnostics?mode=global&environment=staging&brandId=${brandId}`,
        async (url) => {
          if (url.pathname.endsWith("/options")) return response(optionsFor());
          const evidence = globalEvidence("staging");
          evidence.sharedIntegration[0] = {
            ...evidence.sharedIntegration[0],
            status,
            state: "unknown",
            summary: `${status} measured context`,
          };
          return response(evidence);
        },
      );
      try {
        const badge = [...view.container.querySelectorAll("div")]
          .find((element) => element.textContent === `${status} · unknown`);
        assert.ok(badge);
        assert.match(badge.className, new RegExp(className));
      } finally {
        await view.unmount();
      }
    }
  });

  it("restores opaque issue pagination and filters from the URL, including popstate", async () => {
    const view = await mount(
      `http://localhost/admin/boss-diagnostics?mode=cohort&projectId=${projectId}&cohortId=${cohortId}&snapshotId=${snapshotId}&category=membership_eligibility&stage=membership&component=immutable_cohort&issueCursor=50&issueLimit=25`,
      async (url) => {
        if (url.pathname.endsWith("/options")) return response(optionsFor());
        return response(cohortEvidence(Number(url.searchParams.get("issueCursor") || "0")));
      },
    );
    try {
      const initial = view.requests.find((request) => request.pathname.endsWith("/diagnostics"));
      assert.equal(initial?.searchParams.get("issueCursor"), "50");
      assert.equal(initial?.searchParams.get("issueLimit"), "25");
      assert.equal(initial?.searchParams.get("category"), "membership_eligibility");
      assert.equal(initial?.searchParams.get("stage"), "membership");
      assert.equal(initial?.searchParams.get("component"), "immutable_cohort");
      assert.equal(view.requests.some((request) => request.pathname.startsWith("/api/admin/migration/projects/")), false);
      assert.match(view.container.textContent ?? "", /Issue page 3/);

      await browserAction(() => navigate(`/admin/boss-diagnostics?mode=cohort&projectId=${projectId}&cohortId=${cohortId}&snapshotId=${snapshotId}&category=membership_eligibility&stage=membership&component=immutable_cohort&issueCursor=25&issueLimit=25`));
      const restored = view.requests.at(-1);
      assert.equal(restored?.searchParams.get("issueCursor"), "25");
      assert.match(view.container.textContent ?? "", /Issue page 2/);
    } finally {
      await view.unmount();
    }
  });

  it("keeps a late response for an old scope from rendering after a scope-switch race", async () => {
    let resolveStaging!: (value: Response) => void;
    const staging = new Promise<Response>((resolve) => { resolveStaging = resolve; });
    const view = await mount(
      `http://localhost/admin/boss-diagnostics?mode=global&environment=staging&brandId=${brandId}`,
      async (url) => {
        if (url.pathname.endsWith("/options")) return response(optionsFor());
        return url.searchParams.get("environment") === "staging"
          ? staging
          : response(globalEvidence("production"));
      },
    );
    try {
      await browserAction(() => navigate(`/admin/boss-diagnostics?mode=global&environment=production&brandId=${brandId}`));
      assert.match(view.container.textContent ?? "", /production only integration observation/);
      resolveStaging(await response(globalEvidence("staging")));
      await act(flush);
      assert.match(view.container.textContent ?? "", /production only integration observation/);
      assert.doesNotMatch(view.container.textContent ?? "", /staging only integration observation/);
    } finally {
      await view.unmount();
    }
  });

  it("uses an interaction to advance pagination and renders unknown membership and observability evidence truthfully", async () => {
    const view = await mount(
      `http://localhost/admin/boss-diagnostics?mode=cohort&projectId=${projectId}&cohortId=${cohortId}&snapshotId=${snapshotId}&category=membership_eligibility&issueCursor=0&issueLimit=25`,
      async (url) => {
        if (url.pathname.endsWith("/options")) return response(optionsFor());
        return response(cohortEvidence(Number(url.searchParams.get("issueCursor") || "0")));
      },
    );
    try {
      assert.match(view.container.textContent ?? "", /Issues: unknown/);
      assert.match(view.container.textContent ?? "", /Migration evidence state/);
      assert.match(view.container.textContent ?? "", /Verified observability evidence/);
      assert.match(view.container.textContent ?? "", /safe_coverage/);
      assert.match(view.container.textContent ?? "", /Value: unknown/);
      assert.match(view.container.textContent ?? "", /unavailable_without_verified_member_correlation/);
      assert.match(view.container.textContent ?? "", /v1 · 10 members/);
      const next = view.container.querySelector('[data-testid="button-issues-next"]') as HTMLButtonElement | null;
      assert.ok(next);
      await browserAction(() => next.click());
      assert.equal(new URL(window.location.href).searchParams.get("issueCursor"), "25");
      assert.match(view.container.textContent ?? "", /Issue page 2/);
    } finally {
      await view.unmount();
    }
  });

  it("does not expose the project switcher to a non-owner mounted global view", async () => {
    const view = await mount(
      `http://localhost/admin/boss-diagnostics?mode=global&environment=staging&brandId=${brandId}`,
      async (url) => url.pathname.endsWith("/options")
        ? response(optionsFor(false))
        : response(globalEvidence("staging", "admin")),
    );
    try {
      assert.equal(view.container.querySelector('[data-testid="button-diagnostics-migration"]'), null);
      assert.match(view.container.textContent ?? "", /Global authorized scope/);
    } finally {
      await view.unmount();
    }
  });
});