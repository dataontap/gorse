/**
 * Explicit synthetic-only control-plane check. It creates an isolated draft
 * project and retains its audit history; it never calls a carrier or subscriber
 * mutation endpoint. Run only against the development test-login environment.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { canonicalMigrationJson } from "../shared/migration";

if (!process.env.REPLIT_DEV_DOMAIN) throw new Error("Development preview domain is required");
const base = `https://${process.env.REPLIT_DEV_DOMAIN}`;
let cookie = "";
async function request(path: string, body?: unknown, expected = 200, method?: string) {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const setCookie = response.headers.getSetCookie();
  if (setCookie.length) cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
  const data = await response.json();
  assert.equal(response.status, expected, `${path}: ${JSON.stringify(data)}`);
  return data;
}
const hash = (value: unknown) => createHash("sha256").update(canonicalMigrationJson(value)).digest("hex");

await request("/api/admin/migration/projects", undefined, 403);
await request("/api/dev/test-login", { email: "demo-owner@oxio.local" });
const initial = await request("/api/admin/migration/projects");
assert.ok(initial.projects.some((p: any) => p.name === "Legacy BrandVNO → BOSS + KV"));
assert.ok(initial.projects.some((p: any) => p.name === "Melissa Mexico → BOSS + KV"));
const project = await request("/api/admin/migration/projects", {
  name: `Isolated synthetic control check ${randomUUID().slice(0, 8)}`,
  sourceContract: { system: "synthetic-check", status: "proposed" },
  targetContract: { system: "synthetic-check", adapter: "unavailable" },
  environment: "staging",
}, 201);
const path = `/api/admin/migration/projects/${project.id}`;
const source = await request(`${path}/sources`, {
  name: "Synthetic fixture only", sourceType: "synthetic",
  contractStatus: "proposed", metadata: { synthetic: true },
}, 201);
const records = [{
  sourceKey: "synthetic-check-active",
  attributes: { accountStatus: "active", accountId: "synthetic-check-account", expiryAt: "2030-01-01T00:00:00.000Z" },
  provenance: { provider: "synthetic-fixture", version: "v1" },
  observedAt: new Date().toISOString(),
}, {
  sourceKey: "synthetic-check-unknown",
  attributes: { accountStatus: "active", accountId: "synthetic-check-unknown" },
  provenance: { provider: "synthetic-fixture", version: "v1" },
  observedAt: new Date().toISOString(),
}];
const ingestion = await request(`${path}/ingestions`, {
  sourceId: source.id, sourceChecksum: hash(records), schemaMapping: {}, chunkSize: 2,
}, 202);
const chunk = { synthetic: true, complete: true, chunkToken: "synthetic-check-chunk", checksumSha256: hash(records), records };
await request(`${path}/ingestions/${ingestion.id}/chunks`, chunk, 202);
const replay = await request(`${path}/ingestions/${ingestion.id}/chunks`, chunk, 202);
assert.equal(replay.replayed, true);
const cohort = await request(`${path}/cohorts`, {
  name: "Explicit synthetic selection", rules: { requiredAttributes: ["accountStatus"], maxAgeSeconds: 3600 },
  groupingPolicy: { wholeAccountRequired: false, multiLineBoundary: "line" },
}, 201);
const preview = await request(`${path}/cohorts/${cohort.id}/preview?sourceWatermark=${ingestion.id}`);
assert.equal(preview.eligible, 1);
assert.equal(preview.unknown, 1);
const snapshot = await request(`${path}/cohorts/${cohort.id}/freeze`, {
  policyVersion: "synthetic-check-v1", catalogVersion: null, migrationPath: "batch",
  sourceWatermark: ingestion.id, groupingApproved: true,
}, 201);
assert.equal(snapshot.memberCount, 1);
const scopeReference = `synthetic:${snapshot.snapshotId}`;
const policy = {
  version: "synthetic-check-v1", provider: "synthetic-fixture", scopeReference,
  requiredMetrics: [{ metricId: "synthetic_fixture", min: 1, maxAgeSeconds: 3600 }],
};
const approvalInput = {
  snapshotId: snapshot.snapshotId, decision: "approved", policy,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(), rationale: "Synthetic control check only",
};
const missing = await request(`${path}/approvals`, { ...approvalInput, evidence: null }, 201);
assert.equal(missing.decision, "rejected");
assert.equal(missing.gate.outcome, "unknown");
const evidence = {
  provider: "synthetic-fixture", version: "v1", scopeReference, observedAt: new Date().toISOString(),
  metrics: [{ metricId: "synthetic_fixture", value: 1, unit: "fixture", denominator: 1,
    measuredAt: new Date().toISOString(), provenance: "synthetic-only", completeness: "complete",
    freshnessSeconds: 0, availability: "available" }],
};
const approval = await request(`${path}/approvals`, { ...approvalInput, evidence }, 201);
assert.equal(approval.decision, "approved");
const wave = await request(`${path}/waves`, { snapshotId: snapshot.snapshotId, approvalId: approval.id }, 201);
for (const action of ["schedule", "pause", "resume", "stop"]) {
  await request(`${path}/waves/${wave.id}/${action}`, {});
}
await request(`${path}/waves/${wave.id}/resume`, {}, 409);
await request(`${path}/members`);
await request(`${path}/studies`);
await request(`${path}/governance`);
await request(`${path}/controlled-documents`);
const retained = await request(path);
assert.equal(retained.id, project.id);
assert.ok(retained.snapshots.some((saved: any) => saved.id === snapshot.snapshotId),
  "Saved cohort snapshots must remain discoverable after reload");
assert.ok(retained.approvals.some((saved: any) => saved.id === approval.id),
  "Saved approvals must remain discoverable after reload");
await request(path, { status: "archived" }, 200, "PATCH");
console.log("PASS: Owner synthetic import/replay, eligibility, frozen snapshot, missing-evidence rejection, scoped approval, wave controls, and retained audit. No provider writes.");