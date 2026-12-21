import assert from "node:assert/strict";
import test from "node:test";
import { requestMigrationReport } from "../client/src/lib/migration-report-download";

test("report download POST targets the selected project and includes session credentials", async () => {
  let target: string | undefined;
  const result = await requestMigrationReport("project-one", (async (url, init) => {
    target = String(url);
    assert.equal(init?.method, "POST");
    assert.equal(init?.credentials, "include");
    assert.equal(init?.cache, "no-store");
    return new Response("%PDF-1.7 fixture", {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="migration-one-20260914.pdf"' },
    });
  }) as typeof fetch);
  assert.equal(target, "/api/admin/migration/projects/project-one/report.pdf");
  assert.equal(result.filename, "migration-one-20260914.pdf");
  assert.equal(await result.blob.text(), "%PDF-1.7 fixture");
});

test("report errors surface safe JSON and reject non-PDF or invalid bodies", async () => {
  for (const response of [
    new Response('{"error":"Owner access required"}', { status: 403, headers: { "Content-Type": "application/json" } }),
    new Response("<html>login</html>", { headers: { "Content-Type": "text/html" } }),
    new Response("bad", { headers: { "Content-Type": "application/pdf" } }),
  ]) {
    await assert.rejects(requestMigrationReport("project-two", (async () => response) as typeof fetch));
  }
});

test("unsafe attachment filenames never become browser download names", async () => {
  const result = await requestMigrationReport("project-two", (async () =>
    new Response("%PDF-1.7 fixture", { headers: {
      "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="../../bad.pdf"',
    } })) as typeof fetch);
  assert.equal(result.filename, "migration-project-report.pdf");
});