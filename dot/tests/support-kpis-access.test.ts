import { test } from "node:test";
import assert from "node:assert/strict";
import { requireAdmin } from "../server/middleware/auth";

// Both reporting endpoints inherit this gate. Preview roles must not retain
// the caller's real Owner/Admin privilege.
for (const role of ["owner", "admin", "agent", "partner", "user", "tester", "curp"]) {
  test(`support aggregate gate: ${role}`, () => {
    let allowed = false;
    let status = 0;
    const req = { user: { role }, session: {}, isAuthenticated: () => true };
    const res = { status(code: number) { status = code; return this; }, json() {} };
    requireAdmin(req as any, res as any, () => { allowed = true; });
    assert.equal(allowed, role === "owner" || role === "admin");
    assert.equal(status, allowed ? 0 : 403);
  });
}

test("support aggregate gate rejects anonymous and downgraded Owner sessions", () => {
  for (const preview of ["agent", "partner", "user", "tester", "curp"]) {
    let allowed = false;
    const req = { user: { role: "owner" }, session: { viewAsRole: preview }, isAuthenticated: () => true };
    const res = { status(code: number) { assert.equal(code, 403); return this; }, json() {} };
    requireAdmin(req as any, res as any, () => { allowed = true; });
    assert.equal(allowed, false);
  }
  let allowed = false;
  requireAdmin(
    { session: {}, isAuthenticated: () => false } as any,
    { status(code: number) { assert.equal(code, 403); return this; }, json() {} } as any,
    () => { allowed = true; },
  );
  assert.equal(allowed, false);
});