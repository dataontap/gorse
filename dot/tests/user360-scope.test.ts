import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { staffScopeAllows } from "../server/user360-scope";

// =============================================================================
// Task #545 — User 360 staff org-scoping
//
// GET /api/user360/users/:id resolves the target user first, then refuses
// out-of-scope reads with 403 via staffScopeAllows(effectiveRole, actorOrgId,
// targetOrgId). This file covers the pure decision table:
//
//   - admin/owner (effective role): unscoped — always allowed
//   - agent bound to an org: same-org only (cross-org and org→unassigned
//     targets are refused)
//   - agent without an org: org-wide support staff (allowed, matches the
//     existing agent-CRM roster model)
//   - every non-staff role: refused (defence-in-depth behind requireStaff)
//
// Effective-role behaviour: the route derives the role via getEffectiveRole,
// so an admin/owner previewing as "agent" is clamped to the agent rows below.
// =============================================================================

describe("staffScopeAllows", () => {
  it("admin and owner are unscoped", () => {
    for (const role of ["admin", "owner"]) {
      assert.equal(staffScopeAllows(role, null, null), true);
      assert.equal(staffScopeAllows(role, "org-a", "org-b"), true);
      assert.equal(staffScopeAllows(role, null, "org-b"), true);
    }
  });

  it("org-bound agent can only view same-org subscribers", () => {
    assert.equal(staffScopeAllows("agent", "org-a", "org-a"), true);
    assert.equal(staffScopeAllows("agent", "org-a", "org-b"), false);
    assert.equal(staffScopeAllows("agent", "org-a", null), false);
    assert.equal(staffScopeAllows("agent", "org-a", undefined), false);
  });

  it("unassigned agent is org-wide (existing CRM model)", () => {
    assert.equal(staffScopeAllows("agent", null, null), true);
    assert.equal(staffScopeAllows("agent", undefined, "org-b"), true);
  });

  it("non-staff effective roles are always refused", () => {
    for (const role of ["user", "tester", "partner", "curp", "", "unknown"]) {
      assert.equal(staffScopeAllows(role, null, null), false, role);
      assert.equal(staffScopeAllows(role, "org-a", "org-a"), false, role);
    }
  });
});
