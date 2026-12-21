import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ControlledKnowledgeError, MELISSA_ARCHITECTURE_SOURCE, validateControlledUploadFilename } from "../server/migration-knowledge";

test("Melissa controlled-source seed uses a real checksum and opaque private reference", () => {
  assert.match(MELISSA_ARCHITECTURE_SOURCE.checksumSha256, /^[a-f0-9]{64}$/);
  assert.match(MELISSA_ARCHITECTURE_SOURCE.privateSourceReference, /^owner-controlled:\/\//);
  assert.equal(MELISSA_ARCHITECTURE_SOURCE.privateSourceReference.includes("attached_assets"), false);
});
test("controlled uploads reject non-document types", () => {
  assert.doesNotThrow(() => validateControlledUploadFilename("source.pdf"));
  assert.doesNotThrow(() => validateControlledUploadFilename("mapping.csv"));
  for (const name of ["source.exe", "document.pdf.exe", "archive.zip", "no-extension"]) {
    assert.throws(() => validateControlledUploadFilename(name), ControlledKnowledgeError, name);
  }
});
test("controlled routes are owner-only and attachment review is not public/static", () => {
  const routes = readFileSync(new URL("../server/routes-migration-knowledge.ts", import.meta.url), "utf8");
  assert.match(routes, /migrationKnowledgeRouter\.use\(requireOwner\)/);
  assert.match(routes, /memoryStorage\(\)/);
  assert.match(routes, /content: "never-returned"/);
  assert.match(routes, /get\("\/:documentId\/attachment"/);
  assert.match(routes, /Cache-Control", "private, no-store, max-age=0"/);
  assert.match(routes, /X-Content-Type-Options", "nosniff"/);
  assert.doesNotMatch(routes, /sendFile|res\.download|express\.static/);
});
test("review streaming is checksum-verified, opaque-key constrained, and audited before release", () => {
  const source = readFileSync(new URL("../server/migration-knowledge.ts", import.meta.url), "utf8");
  assert.match(source, /openControlledDocumentForOwner/);
  assert.match(source, /sha256File\(filePath\)/);
  assert.match(source, /checksum !== requireChecksum/);
  assert.match(source, /await audit\(String\(document\.id\), input\.actorId, "content_reviewed"/);
  assert.match(source, /\^\[0-9a-f-\]\{36\}\\\.bin\$/);
});
test("state transitions and their audit records use one pinned-client transaction", () => {
  const source = readFileSync(new URL("../server/migration-knowledge.ts", import.meta.url), "utf8");
  assert.match(source, /async function withControlledDocumentTransaction/);
  assert.match(source, /sessionPool\.connect\(\)/);
  assert.match(source, /await client\.query\("BEGIN"\)/);
  assert.match(source, /await client\.query\("COMMIT"\)/);
  assert.match(source, /await client\.query\("ROLLBACK"\)/);
  assert.match(source, /await auditInTransaction\(client, id, input\.actorId, "registered"/);
  assert.match(source, /await auditInTransaction\(client, documentId, input\.actorId, input\.status === "retired"/);
  assert.match(source, /await auditInTransaction\(client, documentId, input\.actorId, "sanitized_knowledge_approved"/);
});
test("reused sanitized artifact references must retain their approved checksum", () => {
  const source = readFileSync(new URL("../server/migration-knowledge.ts", import.meta.url), "utf8");
  assert.match(source, /FOR UPDATE/);
  assert.match(source, /ON CONFLICT \(controlled_document_id,sanitized_artifact_reference\) DO NOTHING/);
  assert.match(source, /SELECT sanitized_checksum_sha256 FROM migration_sanitized_knowledge_reviews/);
  assert.match(source, /sanitized_checksum_sha256\)\.toLowerCase\(\) !== checksum/);
  assert.match(source, /Sanitized artifact reference is already approved with a different checksum", 409/);
});
test("lifecycle schema retains audit/review evidence without cascade deletion", () => {
  const schema = readFileSync(new URL("../migrations/0026_migration_controlled_knowledge_lifecycle.sql", import.meta.url), "utf8");
  assert.match(schema, /migration_sanitized_knowledge_reviews/);
  assert.match(schema, /migration_controlled_document_audit/);
  assert.match(schema, /ON DELETE RESTRICT/);
  assert.doesNotMatch(schema, /ON DELETE CASCADE/);
});
test("sanitized guidance has no controlled checksum or source artifact location", () => {
  const content = [
    ".agents/skills/migration-workspace/SKILL.md", ".agents/skills/boss-kloudville-migration/SKILL.md",
    ".agents/skills/bss-oss-migration/SKILL.md", "docs/migration-workspace-guidance.md",
  ].map((file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8")).join("\n");
  assert.equal(content.includes(MELISSA_ARCHITECTURE_SOURCE.checksumSha256), false);
  assert.doesNotMatch(content, /attached_assets\/.*[Mm]elissa/);
});