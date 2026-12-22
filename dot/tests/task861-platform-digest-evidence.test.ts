import "./helpers/github-fixture";
import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { db, sessionPool } from "../shared/db";
import {
  collectPeriodData,
  generateDigest,
  getMirrorStatus,
  isCompletedDigestPeriod,
  preservedOperationalInputsOf,
  regenerationWouldHelp,
  weeklyPeriodContaining,
} from "../server/platform-digest";
import {
  getGithubCommitsBetween,
  getGithubDeploymentsBetween,
} from "../server/github-activity";
import {
  evaluateMirrorSyncHealth,
  MIRROR_TIP_RECENCY_LIMITATION,
} from "../server/platform-digest-scheduler";

const originalFetch = globalThis.fetch;
const originalToken = process.env.REPLIT_CONNECTORS_HOSTNAME;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalToken === undefined) delete process.env.REPLIT_CONNECTORS_HOSTNAME;
  else process.env.REPLIT_CONNECTORS_HOSTNAME = originalToken;
});

function completedFixturePeriod() {
  return weeklyPeriodContaining(new Date("2024-02-07T12:00:00.000Z"));
}

function successfulGithubFetch(latestCommitAt: string, commits: unknown[] = []) {
  return async (input: string | URL) => {
    const pathname = new URL(String(input)).pathname;
    if (pathname.endsWith("/tags")) return new Response(JSON.stringify([]));
    if (pathname.endsWith("/commits")) {
      const url = new URL(String(input));
      return new Response(JSON.stringify(url.searchParams.get("per_page") === "1"
        ? [{ created_at: latestCommitAt }]
        : commits));
    }
    throw new Error(`unexpected GitHub fixture path: ${pathname}`);
  };
}

function mockPeriodQueries(priorRow?: Record<string, unknown>) {
  const statements: string[] = [];
  const poolMock = mock.method(sessionPool as any, "query", async (text: string) => {
    statements.push(text);
    if (text.includes("SELECT * FROM platform_change_digests")) return { rows: priorRow ? [priorRow] : [] };
    if (text.includes("maintenance_operations")) return { rows: [] };
    if (text.includes("retrospectives")) return { rows: [] };
    if (text.includes("network_alert_occurrences")) return { rows: [{ cnt: 0, distinct_cnt: 0 }] };
    if (text.includes("network_alerts")) return { rows: [{ cnt: 0 }] };
    throw new Error(`unexpected database statement in isolated fixture: ${text}`);
  });
  // GitHub's last-good endpoint cache normally persists successful payloads.
  // Stubbing it makes these behavior tests incapable of touching a real DB.
  const snapshotMock = mock.method(db as any, "execute", async () => ({ rows: [] }));
  return {
    statements,
    restore: () => {
      poolMock.mock.restore();
      snapshotMock.mock.restore();
    },
  };
}

describe("Task #861 platform digest evidence", { concurrency: false }, () => {
  it("rejects malformed commit pagination rather than returning partial period evidence", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    globalThis.fetch = async () =>
      new Response(JSON.stringify([]), { headers: { "x-next-page": "not-a-page" } });

    await assert.rejects(
      () => getGithubCommitsBetween("2024-01-01T00:00:00.000Z", "2024-01-02T00:00:00.000Z", { fresh: true }),
      /empty page .*next-page cursor/,
    );
  });

  it("does not return a first page while a later period-evidence page is unavailable", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    let calls = 0;
    const fetchMock = mock.method(globalThis, "fetch", async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify([{
          id: "page-one", short_id: "page-one", title: "first page",
          author_name: "Fixture", author_email: "fixture@example.test", created_at: "2024-03-01T12:00:00.000Z",
        }]), { headers: { "x-next-page": "2" } });
      }
      return new Response("later page unavailable", { status: 503 });
    });
    try {
      await assert.rejects(
        () => getGithubCommitsBetween("2024-03-01T00:00:00.000Z", "2024-03-02T00:00:00.000Z", { fresh: true }),
        /503/,
      );
      assert.equal(calls, 2, "the pagination cursor must be followed rather than treating page one as complete");
    } finally {
      fetchMock.mock.restore();
    }
  });

  it("fails closed when period deployment tag evidence cannot be fetched", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    globalThis.fetch = async (input) => {
      if (new URL(String(input)).pathname.endsWith("/tags")) {
        throw new Error("tag evidence unavailable");
      }
      // Keep the parallel commit request unresolved. This proves the tag
      // failure itself rejects the collection without allowing a successful
      // commit request to persist a snapshot in this isolated test.
      return new Promise<Response>(() => {});
    };

    await assert.rejects(
      () => getGithubDeploymentsBetween("2024-02-01T00:00:00.000Z", "2024-02-02T00:00:00.000Z", { fresh: true }),
      /tag evidence unavailable/,
    );
  });

  it("records a truly quiet completed period as a covered zero, not unknown evidence", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    const period = completedFixturePeriod();
    const dbFixture = mockPeriodQueries();
    const fetchMock = mock.method(
      globalThis,
      "fetch",
      successfulGithubFetch("2024-02-20T00:00:00.000Z"),
    );
    try {
      const data = await collectPeriodData(period, { fresh: true });
      assert.deepEqual(data.commits, []);
      assert.deepEqual(data.deployments, []);
      assert.equal(data.coverage?.commits.complete, true);
      assert.equal(data.coverage?.deployments.complete, true);
      assert.equal(data.coverage?.commits.through, period.end.toISOString());
      assert.equal(data.provenance?.commits.source, "github");
      assert.equal(data.provenance?.deployments.method, "github-tags-and-commits-period-bounded");
    } finally {
      fetchMock.mock.restore();
      dbFixture.restore();
    }
  });

  it("rejects stale-mirror generation before upserting a report", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    const period = completedFixturePeriod();
    const dbFixture = mockPeriodQueries();
    const fetchMock = mock.method(
      globalThis,
      "fetch",
      successfulGithubFetch("2024-02-05T00:00:00.000Z"),
    );
    try {
      await assert.rejects(
        () => generateDigest(period, { generatedBy: "manual", useAi: false }),
        /does not yet cover the completed period/,
      );
      assert.equal(
        dbFixture.statements.some((text) => text.includes("INSERT INTO platform_change_digests")),
        false,
        "incomplete mirror evidence must not replace a saved report",
      );
    } finally {
      fetchMock.mock.restore();
      dbFixture.restore();
    }
  });

  it("keeps a prior completed row untouched when the authoritative source is unavailable", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    const period = completedFixturePeriod();
    const sourceData = {
      commits: [],
      deployments: [],
      mops: [{ mopNumber: "MOP-7", title: "Historic MOP", changeType: "standard", status: "completed", executedAt: null, completedAt: "2024-02-01" }],
      retrospectives: [],
      alerts: { occurrenceCount: 3, distinctAlerts: 1, criticalCount: 1 },
    };
    const priorRow = {
      id: "saved-row", period_type: period.periodType, period_start: period.start.toISOString(),
      period_end: period.end.toISOString(), period_label: period.label, status: "complete",
      headline: { deployCount: 0, commitCount: 0, mopCount: 1, retroCount: 0, alertOccurrences: 3 },
      source_data: sourceData, narrative: "already saved", ai_generated: false,
      generated_by: "scheduler", generated_at: "2024-02-12T00:00:00.000Z",
    };
    const dbFixture = mockPeriodQueries(priorRow);
    const fetchMock = mock.method(globalThis, "fetch", async () => {
      throw new Error("GitHub fixture unavailable");
    });
    try {
      await assert.rejects(
        () => generateDigest(period, { generatedBy: "manual", useAi: false, preserveOperationalInputs: true }),
        /GitHub fixture unavailable/,
      );
      assert.deepEqual(priorRow.source_data, sourceData, "fixture prior report was never mutated");
      assert.equal(
        dbFixture.statements.some((text) => /\b(?:INSERT|UPDATE|DELETE)\b/i.test(text)),
        false,
        "failure must not write or delete the last-good completed row",
      );
      assert.equal(
        dbFixture.statements.some((text) => text.includes("maintenance_operations")),
        false,
        "repair must use historical operational inputs instead of current tables",
      );
    } finally {
      fetchMock.mock.restore();
      dbFixture.restore();
    }
  });

  it("bypasses a cached period response when fresh evidence is requested", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    const snapshotMock = mock.method(db as any, "execute", async () => ({ rows: [] }));
    let calls = 0;
    const fetchMock = mock.method(globalThis, "fetch", async () => {
      calls++;
      return new Response(JSON.stringify([{
        id: `sha-${calls}`, short_id: `sha-${calls}`, title: `change ${calls}`,
        author_name: "Fixture", author_email: "fixture@example.test", created_at: "2024-01-01T12:00:00.000Z",
      }]));
    });
    const start = "2024-01-01T00:00:00.000Z";
    const end = "2024-01-02T00:00:00.000Z";
    try {
      const cached = await getGithubCommitsBetween(start, end, { fresh: true });
      const staleRead = await getGithubCommitsBetween(start, end);
      const freshRead = await getGithubCommitsBetween(start, end, { fresh: true });
      assert.equal(cached[0]?.sha, "sha-1");
      assert.equal(staleRead[0]?.sha, "sha-1");
      assert.equal(freshRead[0]?.sha, "sha-2");
      assert.equal(calls, 2, "fresh=true must not reuse the in-memory period cache");
    } finally {
      fetchMock.mock.restore();
      snapshotMock.mock.restore();
    }
  });

  it("treats a recent mirror tip as no stale signal, not proof of synchronization", async () => {
    const now = new Date("2024-02-20T12:00:00.000Z");
    const assessment = await evaluateMirrorSyncHealth(now, {
      getLatestCommitDate: async () => "2024-02-20T11:00:00.000Z",
    });
    assert.equal(assessment, "healthy");
    assert.match(MIRROR_TIP_RECENCY_LIMITATION, /cannot prove everything was pushed when the branch is quiet/i);
  });

  it("never lets a stale latest-tip cache make live mirror status or health look current", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    const fetchMock = mock.method(globalThis, "fetch", async () =>
      new Response("source unavailable", { status: 503 }));
    const logMock = mock.method(console, "error", () => {});
    try {
      await assert.rejects(() => getMirrorStatus(), /503/);
      assert.equal(await evaluateMirrorSyncHealth(new Date("2024-02-20T12:00:00.000Z")), "unavailable");
      assert.equal(fetchMock.mock.callCount(), 2, "both assertions make live requests instead of using SWR");
    } finally {
      logMock.mock.restore();
      fetchMock.mock.restore();
    }
  });

  it("queues stale repairs only when the live tip can cover their whole period", () => {
    const stale = {
      periodEnd: "2024-02-12T05:00:00.000Z",
      commitCount: 0,
      commitDataFrom: "github",
      commitCoverageThrough: "2024-02-01T05:00:00.000Z",
    };
    assert.equal(regenerationWouldHelp(stale, "2024-02-11T05:00:00.000Z"), false);
    assert.equal(regenerationWouldHelp(stale, stale.periodEnd), true);
  });

  it("retains operational-input trust when collecting code-only repair evidence", async () => {
    process.env.REPLIT_CONNECTORS_HOSTNAME = "test-token";
    const period = completedFixturePeriod();
    const dbFixture = mockPeriodQueries();
    const fetchMock = mock.method(
      globalThis,
      "fetch",
      successfulGithubFetch("2024-02-20T00:00:00.000Z"),
    );
    const historical = preservedOperationalInputsOf({
      mops: [{ mopNumber: "MOP-9", title: "Historic MOP", changeType: "standard", status: "completed", executedAt: null, completedAt: "2024-02-01" }],
      retrospectives: [],
      alerts: { occurrenceCount: 1, distinctAlerts: 1, criticalCount: 0 },
      coverage: {
        periodStart: period.start.toISOString(),
        periodEnd: period.end.toISOString(),
        commits: { bounded: true, complete: true, through: period.end.toISOString() },
        deployments: { bounded: true, complete: true, through: period.end.toISOString() },
        operationalInputs: { bounded: true, capturedForPeriod: true },
      },
    });
    try {
      const repaired = await collectPeriodData(period, { fresh: true, preservedOperationalInputs: historical });
      assert.equal(repaired.coverage?.operationalInputs.capturedForPeriod, true);
      assert.equal(repaired.provenance?.operationalInputs.source, "preserved-from-prior-digest");
      assert.equal(dbFixture.statements.some((text) => text.includes("maintenance_operations")), false);
    } finally {
      fetchMock.mock.restore();
      dbFixture.restore();
    }
  });

  it("refuses an open/future period before querying sources or persistence", async () => {
    const fetchMock = mock.method(globalThis, "fetch", async () => {
      throw new Error("future period must not fetch");
    });
    const future = {
      periodType: "weekly" as const,
      start: new Date("2099-01-05T05:00:00.000Z"),
      end: new Date("2099-01-12T05:00:00.000Z"),
      label: "future fixture",
    };
    try {
      await assert.rejects(() => collectPeriodData(future), /completed periods only/);
      await assert.rejects(() => generateDigest(future, { useAi: false }), /completed periods only/);
      assert.equal(fetchMock.mock.callCount(), 0);
    } finally {
      fetchMock.mock.restore();
    }
  });

  it("preserves only historical operational inputs for repair and rejects open periods", () => {
    const historical = {
      mops: [{ mopNumber: "MOP-7", title: "Past change", changeType: "standard", status: "completed", executedAt: null, completedAt: "2024-01-02" }],
      retrospectives: [{ title: "Past lesson", sourceType: "incident", sourceLabel: "INC-7", eureka: "Keep it", createdAt: "2024-01-03" }],
      alerts: { occurrenceCount: 4, distinctAlerts: 2, criticalCount: 1 },
      coverage: {
        periodStart: "2024-01-01T00:00:00.000Z",
        periodEnd: "2024-01-08T00:00:00.000Z",
        commits: { bounded: true as const, complete: true, through: "2024-01-08T00:00:00.000Z" },
        deployments: { bounded: true as const, complete: true, through: "2024-01-08T00:00:00.000Z" },
        operationalInputs: { bounded: true as const, capturedForPeriod: true },
      },
    };
    assert.deepEqual(preservedOperationalInputsOf(historical), {
      mops: historical.mops,
      retrospectives: historical.retrospectives,
      alerts: historical.alerts,
      capturedForPeriod: true,
    });
    assert.equal(preservedOperationalInputsOf({ ...historical, coverage: undefined }).capturedForPeriod, null);

    const now = new Date("2024-03-01T00:00:00.000Z");
    assert.equal(
      isCompletedDigestPeriod({ start: new Date("2024-02-01T00:00:00.000Z"), end: new Date("2024-02-08T00:00:00.000Z") }, now),
      true,
    );
    assert.equal(
      isCompletedDigestPeriod({ start: new Date("2024-02-29T00:00:00.000Z"), end: new Date("2024-03-02T00:00:00.000Z") }, now),
      false,
    );
  });

  it("keeps GitHub authoritative and records repair provenance/coverage for consumers", () => {
    const source = readFileSync(resolve(import.meta.dirname, "../server/platform-digest.ts"), "utf8");
    const github = readFileSync(resolve(import.meta.dirname, "../server/github-activity.ts"), "utf8");
    assert.match(source, /if \(isGithubConfigured\(\)\) \{\s+const commits = await getGithubCommitsBetween/s);
    assert.match(source, /preserveOperationalInputs: true/);
    assert.match(source, /source: preservingOperationalInputs \? "preserved-from-prior-digest"/);
    assert.match(source, /source_data->'coverage' AS coverage/);
    assert.match(source, /source_data->'provenance' AS provenance/);
    assert.ok(/ghFetchAllBounded<GhTag>\("\/tags", \{\}, 20\)\.then\(\(result\) => \{\s+if \(!result\.complete\) throw/.test(github), "incomplete tags must fail the digest");
  });
});