import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("member evidence route is Owner-only, bounded, and keyset paginated", () => {
  const route = source("server/routes-migration-members.ts");
  assert.match(route, /migrationMembersRouter\.use\(requireOwner\)/);
  assert.match(route, /max\(100\)/);
  assert.match(route, /LIMIT \$6/);
  assert.match(route, /\(s\.id,cm\.ingestion_record_id\) > \(\$4,\$5\)/);
  assert.match(route, /totalCount/);
  assert.match(route, /countAgeSeconds: 0/);
});

test("member evidence requires verified canonical user/subscription/brand association before operational reads", () => {
  const route = source("server/routes-migration-members.ts");
  assert.match(route, /explicitlyVerified/);
  assert.match(route, /snapshotBrandId !== projectBrandId/);
  assert.match(route, /requested\.subscription_id=s\.id AND requested\.user_id=s\.user_id/);
  assert.match(route, /f\.brand_id=\$2 AND f\.environment=\$3/);
  assert.match(route, /requested\.subscription_id=r\.subscription_id AND requested\.user_id=r\.tester_id/);
  assert.match(route, /No tester report is linked through a verified canonical identity/);
  assert.doesNotMatch(route, /\bINSERT\s+INTO\b|\bUPDATE\s+migration_|\bDELETE\s+FROM\b/i);
});

test("member projection keeps snapshot/current identities and unknown proof separate", () => {
  const route = source("server/routes-migration-members.ts");
  const component = source("client/src/components/migration-members.tsx");
  assert.match(route, /Immutable identities are displayed separately from current state/);
  assert.match(route, /state: "unknown"/);
  assert.match(route, /CANONICAL_IDENTITY_CHANGED/);
  assert.match(route, /TARGET_IDENTITY_CHANGED/);
  assert.match(route, /testerVerificationEvidenceBoundary/);
  assert.match(component, /Owner evidence view — read-only/);
  assert.match(component, /Immutable snapshot identities/);
  assert.match(component, /Load next bounded page/);
  assert.doesNotMatch(component, /apiRequest\("POST"|apiRequest\("PUT"|apiRequest\("PATCH"/);
});