import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRepositoryReadme } from "../server/repository-readme";
import { repositoryProvenance } from "../server/git-activity-provenance";

it("does not infer behind, divergence or deployment from SHA inequality or tip age", () => {
  const different = repositoryProvenance("main", "a".repeat(40), "2026-01-01", "b".repeat(40));
  assert.equal(different.synchronization, "different");
  assert.match(different.message, /not established/);
  assert.equal(repositoryProvenance("main", null, "2026-01-01", null).synchronization, "unverified");
  const matched = repositoryProvenance("main", "a".repeat(40), "2026-01-01", "a".repeat(40));
  assert.equal(matched.synchronization, "matched");
  assert.match(matched.message, /not production deployment proof/);
});

it("serves packaged production README without a git checkout and fails explicitly if missing", () => {
  const cwd = process.cwd();
  const nodeEnv = process.env.NODE_ENV;
  const fixture = mkdtempSync(join(tmpdir(), "repository-docs-"));
  try {
    mkdirSync(join(fixture, "dist"));
    writeFileSync(join(fixture, "README.md"), "development document");
    writeFileSync(join(fixture, "dist/README.md"), "packaged Clerk document");
    process.chdir(fixture);
    process.env.NODE_ENV = "production";
    assert.equal(readRepositoryReadme(), "packaged Clerk document");
    rmSync(join(fixture, "dist/README.md"));
    assert.throws(() => readRepositoryReadme(), /ENOENT/);
    process.env.NODE_ENV = "development";
    assert.equal(readRepositoryReadme(), "development document");
  } finally {
    process.chdir(cwd);
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
    rmSync(fixture, { recursive: true, force: true });
  }
});

it("documents retired browser login separately from unchanged machine authentication", () => {
  const readme = readFileSync("README.md", "utf8");
  assert.match(readme, /issuer-scoped active identity binding/);
  assert.match(readme, /retained|Retained/);
  assert.match(readme, /Machine authentication remains separate/);
  assert.doesNotMatch(readme, /Passport\.js for session auth|Passport\.js with/);
  const routes = readFileSync("server/routes.ts", "utf8");
  assert.match(routes, /readRepositoryReadme\(\)/);
  assert.match(readFileSync("package.json", "utf8"), /package-repository-docs/);
});
