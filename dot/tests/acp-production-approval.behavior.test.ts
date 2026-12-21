import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  isExactApprovedProductionPolicy,
  parseActivationPolicy,
  productionApprovalRequestSchema,
  productionPolicyHash,
  verifyProductionChallenge,
  commitProductionApproval,
  commitProductionPolicyMutation,
  type ActivationPolicyInput,
} from "../server/acp-production-approval";

const policy = (change: Partial<ActivationPolicyInput> = {}): ActivationPolicyInput => ({
  enabled: true,
  organizationId: "org-a",
  brandId: "brand-a",
  allowedProfileIds: ["profile-b", "profile-a"],
  perKeyHourlyCap: 2,
  perKeyDailyCap: 10,
  ...change,
});

describe("production approval code used by admin routes", () => {
  it("strict normal policy parsing rejects client-provided approval booleans", () => {
    assert.equal(parseActivationPolicy({ ...policy(), productionApproved: true }).success, false);
    assert.equal(parseActivationPolicy(policy()).success, true);
  });

  it("requires prior approval and preserves only an unchanged complete configuration", () => {
    assert.equal(isExactApprovedProductionPolicy(policy(), null), false);
    assert.equal(isExactApprovedProductionPolicy(policy(), { ...policy(), productionApprovedAt: null }), false);
    const approved = { ...policy(), productionApprovedAt: new Date() };
    assert.equal(isExactApprovedProductionPolicy(policy(), approved), true);
    // Allowlist order is canonicalized, rather than creating a false material edit.
    assert.equal(isExactApprovedProductionPolicy(policy({ allowedProfileIds: ["profile-a", "profile-b"] }), approved), true);
    for (const changed of [
      policy({ organizationId: "org-b" }),
      policy({ brandId: "brand-b" }),
      policy({ allowedProfileIds: ["profile-a"] }),
      policy({ perKeyHourlyCap: 3 }),
      policy({ perKeyDailyCap: 11 }),
      policy({ enabled: false }),
    ]) assert.equal(isExactApprovedProductionPolicy(changed, approved), false);
  });

  it("hashes every relevant field deterministically", () => {
    const base = productionPolicyHash(policy());
    assert.equal(base, productionPolicyHash(policy({ allowedProfileIds: ["profile-a", "profile-b"] })));
    for (const changed of [
      policy({ organizationId: null }), policy({ brandId: null }),
      policy({ allowedProfileIds: ["profile-a"] }), policy({ perKeyHourlyCap: 9 }),
      policy({ perKeyDailyCap: 99 }), policy({ enabled: false }),
    ]) assert.notEqual(productionPolicyHash(changed), base);
  });

  it("accepts a challenge only for matching actor, hash, expiry, and unused state", () => {
    const now = new Date("2030-01-01T00:00:00Z");
    const challenge = {
      actorUserId: "admin-a", policyHash: productionPolicyHash(policy()),
      policyRevision: 0, expiresAt: new Date(now.getTime() + 300_000), consumedAt: null,
    };
    assert.equal(verifyProductionChallenge(challenge, "admin-a", policy(), now), true);
    assert.equal(verifyProductionChallenge(challenge, "admin-b", policy(), now), false);
    assert.equal(verifyProductionChallenge(challenge, "admin-a", policy({ perKeyDailyCap: 11 }), now), false);
    assert.equal(verifyProductionChallenge({ ...challenge, expiresAt: now }, "admin-a", policy(), now), false);
    assert.equal(verifyProductionChallenge({ ...challenge, consumedAt: now }, "admin-a", policy(), now), false);
    // This mirrors the route's transactionally persisted consumedAt transition.
    challenge.consumedAt = now;
    assert.equal(verifyProductionChallenge(challenge, "admin-a", policy(), now), false);
  });

  it("requires the exact confirmation phrase and complete proposed policy", () => {
    const valid = { challengeId: "x".repeat(32), confirmation: "ENABLE PRODUCTION", policy: policy() };
    assert.equal(productionApprovalRequestSchema.safeParse(valid).success, true);
    for (const confirmation of ["enable production", "ENABLE PRODUCTION ", "YES", ""]) {
      assert.equal(productionApprovalRequestSchema.safeParse({ ...valid, confirmation }).success, false);
    }
    const { perKeyDailyCap: _missing, ...incomplete } = policy();
    assert.equal(productionApprovalRequestSchema.safeParse({ ...valid, policy: incomplete }).success, false);
  });

  it("wires exact comparison and atomic consume-before-save into the API routes", () => {
    const source = readFileSync(resolve(import.meta.dirname, "../server/acp-activation-admin.ts"), "utf8");
    assert.match(source, /isExactApprovedProductionPolicy\(value,/);
    const approval = source.slice(source.indexOf('router.post("/policy/production/approve"'));
    assert.match(approval, /FOR UPDATE/);
    assert.ok(approval.indexOf("consumedAt: new Date()") < approval.indexOf("tx.update(acpActivationPolicies)"));
  });

  it("serializes stale challenges against kill switches and other approvals", async () => {
    const challenges = new Map<string, any>();
    let revision = 0;
    let enabled = false;
    let tail = Promise.resolve();
    const locked = <T>(work: () => Promise<T>) => {
      const next = tail.then(work, work);
      tail = next.then(() => undefined, () => undefined);
      return next;
    };
    const repository = {
      withLockedState: <T>(id: string, work: (state: any) => Promise<T>) => locked(() => work({
        challenge: challenges.get(id) || null,
        policyRevision: revision,
        consumeAndWrite: async (next: number) => {
          challenges.get(id).consumedAt = new Date();
          revision = next;
          enabled = true;
        },
      })),
    };
    const issue = (id: string) => challenges.set(id, {
      actorUserId: "admin-a", policyHash: productionPolicyHash(policy()), policyRevision: revision,
      expiresAt: new Date(Date.now() + 60_000), consumedAt: null,
    });
    const approve = (id: string) => commitProductionApproval(repository, { challengeId: id, actorUserId: "admin-a", policy: policy() });
    const kill = () => commitProductionPolicyMutation({
      withLockedPolicy: work => locked(() => work(revision)),
    }, async next => { enabled = false; revision = next; });

    issue("before-kill");
    assert.equal(await approve("before-kill"), true);
    await kill();
    assert.equal(enabled, false, "a kill committed after approval must win");

    issue("killed-first");
    await kill();
    assert.equal(await approve("killed-first"), false, "a challenge preceding a kill must become stale");

    issue("one"); issue("two");
    const results = await Promise.all([approve("one"), approve("two")]);
    assert.deepEqual(results.sort(), [false, true], "only one challenge from a revision may commit");
    assert.equal(enabled, true);
  });

  it("declares durable revision fields in schema and migration", () => {
    const schema = readFileSync(resolve(import.meta.dirname, "../shared/schema.ts"), "utf8");
    const migration = readFileSync(resolve(import.meta.dirname, "../migrations/0014_acp_controlled_activation.sql"), "utf8");
    assert.match(schema, /revision: integer\("revision"\)\.notNull\(\)\.default\(0\)/);
    assert.match(schema, /policyRevision: integer\("policy_revision"\)\.notNull\(\)/);
    assert.match(migration, /ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0/);
    assert.match(migration, /ADD COLUMN IF NOT EXISTS policy_revision INTEGER NOT NULL DEFAULT 0/);
  });
});