import assert from "node:assert/strict";
import test from "node:test";
import { requireOwner } from "../server/middleware/auth";

for (const role of ["admin", "agent", "partner", "tester", "user", "subscriber", "curp"]) {
  test(`migration shared Owner boundary denies authenticated ${role}`, () => {
    let status = 0;
    let next = false;
    requireOwner(
      { user: { role }, session: {}, isAuthenticated: () => true } as any,
      { status(code: number) { status = code; return this; }, json() {} } as any,
      () => { next = true; },
    );
    assert.equal(status, 403);
    assert.equal(next, false);
  });
}
test("migration Owner boundary denies unauthenticated owner and downgraded owner", () => {
  for (const [authenticated, session] of [[false, {}], [true, { viewAsRole: "agent" }]] as const) {
    let status = 0;
    requireOwner(
      { user: { role: "owner" }, session, isAuthenticated: () => authenticated } as any,
      { status(code: number) { status = code; return this; }, json() {} } as any,
      () => assert.fail("Owner boundary unexpectedly passed"),
    );
    assert.equal(status, 403);
  }
});