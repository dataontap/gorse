import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  drillDownProtectedIdentityAttribution,
  registerObservabilityIdentitySource,
  registerProtectedIdentityCrosswalk,
  resolveImmutableMembershipSnapshotConsumer,
  type PinnedPgClient,
  type PinnedPgPool,
  type TrustedObservabilityOwner,
} from "../server/observability-identity";
import { buildEvidenceQueryParts } from "../server/observability";

const owner: TrustedObservabilityOwner = {
  userId: "owner-1", role: "owner", trusted: true,
};

function poolWith(rows: Record<string, unknown>[][]): PinnedPgPool & { queries: string[]; released: boolean } {
  const queries: string[] = [];
  let released = false;
  const client: PinnedPgClient = {
    async query<Row extends Record<string, unknown>>(text: string) {
      queries.push(text);
      return { rows: (rows.shift() ?? []) as Row[], rowCount: 1 };
    },
    release() { released = true; },
  };
  return {
    queries,
    get released() { return released; },
    async connect() { return client; },
  };
}

describe("protected observability identity", () => {
  it("rejects a source-supplied identity unless an owner registers a canonical crosswalk", async () => {
    const pool = poolWith([]);
    await assert.rejects(
      registerProtectedIdentityCrosswalk({
        sourceId: "source-1",
        sourceSubjectReference: "crosswalk:subject-1",
        canonical: {
          accountId: "account-1", userId: "user-from-source", lineAssignmentId: "line-1",
          brandId: "brand-1", environment: "production",
        },
        provenance: "approved source contract", verifiedAt: "2026-01-01T00:00:00.000Z",
        validUntil: "2026-01-02T00:00:00.000Z",
      }, { userId: "not-owner", role: "admin", trusted: true } as never, { pool }),
      { status: 403 },
    );
    assert.equal(pool.queries.length, 0);
  });

  it("pins crosswalk verification to canonical account/user/line/brand/environment joins", async () => {
    const pool = poolWith([
      [], // BEGIN
      [], // parent-source advisory lock
      [], // crosswalk advisory lock
      [{ source_authorizer_id: "membership-authorizer-1", subscription_id: 7 }],
      [{ id: "crosswalk-row-1" }],
      [], // COMMIT
    ]);
    const result = await registerProtectedIdentityCrosswalk({
      sourceId: "source-1",
      sourceSubjectReference: "crosswalk:subject-1",
      canonical: {
        accountId: "account-1", userId: "canonical-user-1", lineAssignmentId: "assignment-1",
        brandId: "brand-1", environment: "production",
      },
      provenance: "operator verified canonical catalog",
      verifiedAt: "2026-01-01T00:00:00.000Z",
      validUntil: "2026-02-01T00:00:00.000Z",
    }, owner, { pool, now: () => new Date("2026-01-15T00:00:00.000Z") });
    assert.equal(result.state, "verified");
    assert.equal(result.canonical?.subscriptionId, 7);
    assert.match(pool.queries.join("\n"), /catalog_assignments assignment/);
    assert.match(pool.queries.join("\n"), /subscription\.user_id = canonical_user\.id/);
    assert.match(pool.queries.join("\n"), /plan\.brand_id = brand\.id/);
    assert.match(pool.queries.join("\n"), /catalog_external_bindings binding/);
    assert.match(pool.queries.join("\n"), /source\.environment_scope = \$6/);
    assert.equal(pool.released, true);
  });

  it("denies replacement of an authorizer binding after protected crosswalk history", async () => {
    const pool = poolWith([
      [], // BEGIN
      [], // parent-source advisory lock
      [{ id: "source-1" }],
      [{ source_authorizer_id: "membership-authorizer-old" }],
      [{ has_crosswalk: true, has_protected_observation: false }],
      [], // ROLLBACK
    ]);
    await assert.rejects(
      registerObservabilityIdentitySource({
        sourceId: "source-1",
        sourceAuthorizerId: "membership-authorizer-new",
        provenance: "replacement authority",
      }, owner, { pool }),
      /authorizer is immutable after protected identity or observation history/,
    );
    assert.match(pool.queries.join("\n"), /FOR UPDATE/);
    assert.match(pool.queries.join("\n"), /observability_identity_crosswalks/);
    assert.equal(pool.released, true);
  });

  it("binds membership evidence references to the resolver-verified authorizer", () => {
    const result = buildEvidenceQueryParts({
      window: { from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2026-01-02T00:00:00.000Z") },
      metricIds: ["service-activation"],
      scope: { organizationId: "account-1", brandId: "brand-1", environment: "production" },
      filters: [],
    } as never, {
      sourceId: "source-1",
      sourceAuthorizerId: "membership-authorizer-new",
      protectedSubjectReferences: ["crosswalk:subject-1"],
      scope: { organizationId: "account-1", brandId: "brand-1", environment: "production" },
    }, true);
    const authorizerParameter = result.args.indexOf("membership-authorizer-new") + 1;
    assert.notEqual(authorizerParameter, 0);
    assert.match(
      result.where,
      new RegExp(`crosswalk\\.source_authorizer_id = \\$${authorizerParameter}`),
    );
    // Therefore a retained crosswalk from membership-authorizer-old cannot
    // match the predicate after the resolver verified a different authority.
  });

  it("returns explicit unknown and stale attribution rather than inferred ownership", async () => {
    const unknownPool = poolWith([[], [], []]);
    const unknown = await drillDownProtectedIdentityAttribution(
      "source-1", "crosswalk:missing", owner, { pool: unknownPool },
    );
    assert.equal(unknown.state, "unknown");
    assert.equal(unknown.canonical, undefined);

    const stalePool = poolWith([[], [{
      source_id: "source-1", source_subject_reference: "crosswalk:old",
      canonical_account_id: "account-1", canonical_user_id: "user-1",
      canonical_line_assignment_id: "line-1", canonical_subscription_id: 9,
      canonical_brand_id: "brand-1", environment: "production",
      attribution_status: "verified", provenance: "prior canonical proof",
      verified_at: "2026-01-01T00:00:00.000Z", valid_until: "2026-01-02T00:00:00.000Z",
    }], []]);
    const stale = await drillDownProtectedIdentityAttribution(
      "source-1", "crosswalk:old", owner,
      { pool: stalePool, now: () => new Date("2026-01-03T00:00:00.000Z") },
    );
    assert.equal(stale.state, "stale");
    assert.equal(stale.provenance, "prior canonical proof");
    assert.equal(stale.staleAt, "2026-01-02T00:00:00.000Z");
  });

  it("uses a source-scoped immutable membership authorizer and exposes bounded aggregates only", async () => {
    const pool = poolWith([[], [{
      id: "source-1", organization_id: "account-1", brand_id: "brand-1",
      environment_scope: "production", source_authorizer_id: "membership-authorizer-1",
    }], []]);
    const context = await resolveImmutableMembershipSnapshotConsumer(
      { sourceId: "source-1", membershipSnapshotReference: "membership-snapshot:abc" },
      owner,
      {
        async resolveImmutableSnapshot(input) {
          assert.equal(input.sourceAuthorizerId, "membership-authorizer-1");
          assert.equal(input.principal, owner);
          return {
            snapshotId: "snapshot-1", sourceAuthorizerId: input.sourceAuthorizerId, immutable: true,
            complete: true,
            scope: { organizationId: "account-1", brandId: "brand-1", environment: "production" },
            capturedAt: "2026-01-01T00:00:00.000Z", validUntil: "2026-02-01T00:00:00.000Z",
            protectedSubjectReferences: ["crosswalk:subject-1", "crosswalk:subject-2", "crosswalk:subject-3"],
            memberCount: 3, materializedFeatures: [{ key: "eligible", count: 2, ratio: 2 / 3 }],
            provenance: "membership snapshot v1",
          };
        },
      },
      { pool, now: () => new Date("2026-01-15T00:00:00.000Z") },
    );
    assert.equal(context.executionOwnership, "external-only");
    assert.equal(context.completeness, "complete");
    assert.deepEqual(context.materializedFeatures, [{ key: "eligible", count: 2, ratio: 2 / 3 }]);
    assert.equal(Object.isFrozen(context.materializedFeatures), true);
  });

  it("rejects opaque cohort access before it can reach a membership authorizer", async () => {
    const pool = poolWith([]);
    let called = false;
    await assert.rejects(
      resolveImmutableMembershipSnapshotConsumer(
        { sourceId: "source-1", membershipSnapshotReference: "cohort:arbitrary" },
        owner,
        { async resolveImmutableSnapshot() { called = true; return null; } },
        { pool },
      ),
      { status: 400 },
    );
    assert.equal(called, false);
    assert.equal(pool.queries.length, 0);
  });

  it("rejects incomplete or over-large membership materialization rather than claiming a complete cohort", async () => {
    const sourceRow = {
      id: "source-1", organization_id: "account-1", brand_id: "brand-1",
      environment_scope: "production", source_authorizer_id: "membership-authorizer-1",
    };
    await assert.rejects(
      resolveImmutableMembershipSnapshotConsumer(
        { sourceId: "source-1", membershipSnapshotReference: "membership-snapshot:incomplete" },
        owner,
        {
          async resolveImmutableSnapshot() {
            return {
              snapshotId: "snapshot-incomplete", sourceAuthorizerId: "membership-authorizer-1",
              immutable: true, complete: true,
              scope: { organizationId: "account-1", brandId: "brand-1", environment: "production" },
              capturedAt: "2026-01-01T00:00:00.000Z", memberCount: 1,
              protectedSubjectReferences: [], materializedFeatures: [], provenance: "authorizer proof",
            };
          },
        },
        { pool: poolWith([[], [sourceRow], []]) },
      ),
      /memberCount must equal/,
    );
    await assert.rejects(
      resolveImmutableMembershipSnapshotConsumer(
        { sourceId: "source-1", membershipSnapshotReference: "membership-snapshot:large" },
        owner,
        {
          async resolveImmutableSnapshot() {
            return {
              snapshotId: "snapshot-large", sourceAuthorizerId: "membership-authorizer-1",
              immutable: true, complete: true,
              scope: { organizationId: "account-1", brandId: "brand-1", environment: "production" },
              capturedAt: "2026-01-01T00:00:00.000Z", memberCount: 5_001,
              protectedSubjectReferences: Array.from({ length: 5_001 }, (_, index) => `crosswalk:subject-${index}`),
              materializedFeatures: [], provenance: "authorizer proof",
            };
          },
        },
        { pool: poolWith([[], [sourceRow], []]) },
      ),
      /exceeds the materialized consumer bound/,
    );
  });

  it("surfaces an authorizer-held large snapshot as explicitly blocked", async () => {
    const sourceRow = {
      id: "source-1", organization_id: "account-1", brand_id: "brand-1",
      environment_scope: "production", source_authorizer_id: "membership-authorizer-1",
    };
    await assert.rejects(
      resolveImmutableMembershipSnapshotConsumer(
        { sourceId: "source-1", membershipSnapshotReference: "membership-snapshot:held-large" },
        owner,
        { async resolveImmutableSnapshot() { return { blocked: true, reason: "snapshot exceeds materialization bound" }; } },
        { pool: poolWith([[], [sourceRow], []]) },
      ),
      /blocked by its authorizer/,
    );
  });
});