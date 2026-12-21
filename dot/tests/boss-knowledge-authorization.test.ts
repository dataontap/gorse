import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  BOSS_KNOWLEDGE_DOCUMENTS,
  canReadPrivateKnowledge,
  isOwnerOnlyCmsArticle,
  isPrivateKnowledgeFilename,
} from "../server/boss-knowledge";

test("BOSS knowledge catalog contains metadata only and is owner-only", () => {
  assert.ok(BOSS_KNOWLEDGE_DOCUMENTS.length > 0);
  for (const document of BOSS_KNOWLEDGE_DOCUMENTS) {
    assert.equal(document.sensitivity, "owner-only");
    assert.equal("path" in document, false);
    assert.equal("content" in document, false);
    assert.equal("credentials" in document, false);
  }
});

test("CMS articles marked BOSS/private are owner-only", () => {
  assert.equal(isOwnerOnlyCmsArticle({ category: "BOSS" }), true);
  assert.equal(isOwnerOnlyCmsArticle({ origin: "boss-private" }), true);
  assert.equal(isOwnerOnlyCmsArticle({ tags: ["boss-private"] }), true);
  assert.equal(isOwnerOnlyCmsArticle({ category: "Technical", origin: "walkthrough" }), false);
});

test("uploaded BOSS corpus is quarantined from generic knowledge ingestion", () => {
  for (const filename of [
    "0_TMF_641_Request_Samples.json",
    "1_plan_provisioning_fields.docx",
    "5_KV_-_Plan_related_BVNO_APIs.docx",
    "6_Kloudville_TMF_641_Request_Samples.postman_collection.json",
    "7_Boss-Gateway_External_sample_request_and_responses.docx",
    "8_Boss_Gateway_Integration_guide.docx",
    "9_boss_gateway_openapi.yaml",
    "OXIO_BSS_Integration_Guide_v1.pdf",
    "OXIO_Melissa_Migration.pptx_1789230616854.pdf",
  ]) {
    assert.equal(isPrivateKnowledgeFilename(filename), true, filename);
  }
  assert.equal(isPrivateKnowledgeFilename("OXIO_API_QUICKSTART_GUIDE.md"), false);
});

test("generic knowledge routes require quarantine and CMS PATCH checks merged classification", () => {
  const helpRoutes = readFileSync(new URL("../server/routes-help-articles.ts", import.meta.url), "utf8");
  const cmsRoutes = readFileSync(new URL("../server/routes-cms.ts", import.meta.url), "utf8");
  const appRoutes = readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8");
  assert.match(helpRoutes, /knowledge-docs\/context", requireAuth/);
  assert.match(helpRoutes, /isPrivateKnowledgeFilename\(filename\)\) continue/);
  assert.match(helpRoutes, /BOSS\/Kloudville source files are quarantined/);
  assert.match(cmsRoutes, /const mergedArticle = \{ \.\.\.existingArticle, \.\.\.validated \}/);
  assert.match(cmsRoutes, /isOwnerOnlyCmsArticle\(mergedArticle\)/);
  assert.match(appRoutes, /app\.use\("\/attached_assets",/);
  assert.match(appRoutes, /Attached source assets are not publicly served/);

  // Model the attempted admin reclassification: classification is evaluated
  // after applying the patch, not only against the old article.
  const normalArticle = { category: "Technical", status: "published" };
  const attemptedUpdate = { ...normalArticle, category: "BOSS" };
  assert.equal(isOwnerOnlyCmsArticle(attemptedUpdate), true);
});

test("subscriber and admin generic knowledge access is denied for private classification", () => {
  const privateDocument = { category: "BOSS", origin: "boss-private" };
  for (const role of ["subscriber", "admin"]) {
    assert.equal(canReadPrivateKnowledge(role, privateDocument), false, `${role} must be denied`);
  }
  assert.equal(canReadPrivateKnowledge("owner", privateDocument), true);
  assert.equal(canReadPrivateKnowledge("admin", { category: "Technical" }), true);
});