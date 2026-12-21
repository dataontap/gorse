import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  MigrationSimulation,
  simulationMembersQueryKey,
  simulationStartRealRequest,
  simulationStatusQueryKey,
} from "../client/src/components/migration-simulation";

const projectId = "11111111-1111-4111-8111-111111111111";

const capacity = {
  source: "server_quota" as const,
  quotaBytes: 200_000_000_000,
  databaseBytes: 10_000_000_000,
  reserveBytes: 15_000_000_000,
  usableQuotaHeadroomBytes: 175_000_000_000,
  isOsFreeSpace: false as const,
  note: "Database quota minus current database size and reserved maintenance margin.",
};

function renderStatus(status: Record<string, unknown>, project = projectId) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(simulationStatusQueryKey(project), status);
  queryClient.setQueryData(["/api/admin/migration", "projects", project, "simulation", "catalog-options"], {
    options: [],
    readOnly: true,
    note: "Read-only",
  });
  queryClient.setQueryData(["/api/admin/migration", "projects", project, "simulation", "capacity"], capacity);
  return renderToString(
    React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(MigrationSimulation, { projectId: project, projectName: "Initial project" }),
    ),
  );
}

function renderUnseeded(project = projectId) {
  return renderStatus({
    projectId: project,
    allowed: true,
    executionMode: "simulation",
    fence: 0,
    capacity,
    activeRun: null,
    synthetic: true,
    liveWritesEnabled: false,
  }, project);
}

describe("migration simulation UI contract", () => {
  it("renders an unseeded valid response explicitly instead of fabricating counts", () => {
    const html = renderUnseeded();
    assert.match(html, /No active synthetic run exists/);
    assert.match(html, /No active synthetic run is available for inspection/);
    assert.match(html, /Server quota measurement/);
    assert.doesNotMatch(html, />1,000,000</);
    assert.doesNotMatch(html, />10,000,000</);
  });

  it("renders nested cohort simulation summaries and leaves unmarked cohorts pending", () => {
    const cohort = {
      id: "cohort-1",
      name: "Owner cohort",
      status: "draft",
      snapshots: [],
      simulationSummary: {
        sourceWatermark: "wm-42",
        eligible: 12,
        blocked: 3,
        unknown: 1,
        total: 16,
        calculatedAt: "2025-01-02T03:04:05.000Z",
        cohortKey: "controlled-consumer",
      },
    };
    const unmarked = {
      id: "cohort-2",
      name: "Owner-authored draft",
      status: "draft",
      snapshots: [],
    };
    const html = renderStatus({
      projectId,
      allowed: true,
      executionMode: "simulation",
      fence: 2,
      capacity,
      activeRun: {
        id: "run-1",
        state: "running",
        scenarioVersion: "synthetic-population-v2",
        generatedUsers: 12,
        generatedLines: 14,
        generatedAccounts: 10,
        targetUsers: 20,
        targetLines: 22,
        targetAccounts: 18,
        canonicalIngestionJobId: null,
        canonicalBoundaryState: "not_started",
        capacity: { requiredBytes: 100, measuredAvailableBytes: 200, sufficient: true, measurementContext: "server quota" },
        catalog: [],
        distributions: { segments: {}, lifecycle: {}, progress: {}, lineTypes: {} },
        waves: [],
        exceptions: [],
        checkpoints: [],
        cohorts: [cohort, unmarked],
      },
      synthetic: true,
      liveWritesEnabled: false,
      target: { users: 20, accounts: 18, lines: 22 },
      generated: { users: 12, accounts: 10, lines: 14 },
      counts: { users: 12, accounts: 10, lines: 14 },
      progress: [],
      distributions: { segments: [], lifecycles: [], lineTypes: [], plans: [], catalogGaps: [] },
      waves: [],
      exceptions: [],
      checkpoints: [],
      cohorts: [cohort, unmarked],
    });
    assert.match(html, /Simulation summary.*source watermark.*wm-42/);
    assert.match(html, /Eligible.*12.*blocked.*3.*unknown.*1.*total.*16/);
    assert.match(html, /Controlled cohort.*controlled-consumer/);
    assert.match(html, /Simulation summary pending/);
    assert.match(html, /no simulation cohort counts are claimed/);
    assert.doesNotMatch(html, /Owner-authored draft.*eligible/);
  });

  it("binds the start-real request to project, run, and generation fence", () => {
    const request = simulationStartRealRequest(projectId, "22222222-2222-4222-8222-222222222222", 7, projectId);
    assert.match(request.endpoint, new RegExp(`/projects/${projectId}/simulation/start-real$`));
    assert.deepEqual(request.body, {
      confirmation: "CLEAR_SIMULATION_AND_START_REAL",
      confirmProjectId: projectId,
      expectedFence: 7,
      runId: "22222222-2222-4222-8222-222222222222",
    });
    const stale = simulationStartRealRequest(projectId, request.body.runId, 8, projectId);
    assert.notDeepEqual(stale.body.expectedFence, request.body.expectedFence);
  });

  it("resets keyset identity when project or scope changes", () => {
    assert.notDeepEqual(simulationStatusQueryKey(projectId), simulationStatusQueryKey("33333333-3333-4333-8333-333333333333"));
    assert.notDeepEqual(simulationMembersQueryKey(projectId, "user"), simulationMembersQueryKey(projectId, "account"));
    assert.deepEqual(simulationMembersQueryKey(projectId, "line"), [
      "/api/admin/migration",
      "projects",
      projectId,
      "simulation",
      "members",
      "line",
    ]);
  });
});