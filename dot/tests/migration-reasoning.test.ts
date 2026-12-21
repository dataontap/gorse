import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  canAccessMigrationReasoning,
  migrationReasoningQuestionSchema,
  migrationReasoningSurfaceSchema,
  reasoningRouteContract,
  reasoningSessionKey,
  reasoningSystemPrompt,
} from "../server/migration/reasoning";

describe("Task #858 migration reasoning boundaries", () => {
  it("is Owner-only at the route boundary", () => {
    assert.equal(canAccessMigrationReasoning("owner"), true);
    for (const role of [undefined, "user", "agent", "admin", "partner", "tester"]) {
      assert.equal(canAccessMigrationReasoning(role), false, `${role ?? "anonymous"} must be denied`);
    }
    assert.equal(reasoningRouteContract.ownerOnly, true);
  });

  it("accepts only the two isolated surfaces and bounds questions", () => {
    assert.deepEqual(migrationReasoningSurfaceSchema.options, ["cohort-selection", "migration-control"]);
    assert.throws(() => migrationReasoningSurfaceSchema.parse("global"), /invalid enum/i);
    assert.equal(migrationReasoningQuestionSchema.parse("  Is evidence current?  "), "Is evidence current?");
    assert.throws(() => migrationReasoningQuestionSchema.parse(""), /at least 1/i);
    assert.throws(() => migrationReasoningQuestionSchema.parse("q".repeat(801)), /800/i);
  });

  it("keeps session records separate by both surface and project", () => {
    const firstProject = "00000000-0000-4000-8000-000000000001";
    const secondProject = "00000000-0000-4000-8000-000000000002";
    const cohort = reasoningSessionKey(firstProject, "cohort-selection");
    const control = reasoningSessionKey(firstProject, "migration-control");
    assert.notEqual(cohort, control);
    assert.notEqual(cohort, reasoningSessionKey(secondProject, "cohort-selection"));
    assert.match(cohort, /migration-reasoning:v1:cohort-selection/);
    assert.match(control, /migration-reasoning:v1:migration-control/);
  });

  it("uses distinct prompts with no tools or mutation authority", () => {
    const cohort = reasoningSystemPrompt("cohort-selection").replace(/\s+/g, " ");
    const control = reasoningSystemPrompt("migration-control").replace(/\s+/g, " ");
    assert.notEqual(cohort, control);
    assert.match(cohort, /cannot select members, change cohort rules, freeze snapshots, approve anything, dispatch/i);
    assert.match(control, /cannot alter a wave, make or revoke an approval, change policy, dispatch/i);
    for (const prompt of [cohort, control]) {
      assert.match(prompt, /controlled-document content/i);
      assert.match(prompt, /raw record attributes/i);
      assert.match(prompt, /call tools/i);
    }
    assert.equal(reasoningRouteContract.toolDispatch, false);
    assert.equal(reasoningRouteContract.mutations, false);
    assert.equal(reasoningRouteContract.approvalActions, false);
    assert.equal(reasoningRouteContract.networkActions, false);
    assert.equal(reasoningRouteContract.questionPersistence, false);
  });
});