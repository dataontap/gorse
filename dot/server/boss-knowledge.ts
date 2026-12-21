/**
 * Sanitized index of the privately uploaded BSS/OSS reference material.
 *
 * The original uploads intentionally remain outside the public/static asset
 * roots.  This module contains only metadata and implementation guidance that
 * is safe to show in the owner console; it never returns a source-file path,
 * document bytes, credentials, subscriber data, or request samples.
 */

export type BossKnowledgeDocument = {
  id: string;
  title: string;
  sourceType: "integration-guide" | "field-reference" | "api-reference" | "migration-plan";
  vendor: "Dot" | "Kloudville" | "BOSS gateway";
  topics: string[];
  summary: string;
  sensitivity: "owner-only";
};

export const BOSS_KNOWLEDGE_DOCUMENTS: readonly BossKnowledgeDocument[] = [
  {
    id: "oxio-bss-integration-guide",
    title: "Dot BSS Integration Guide",
    sourceType: "integration-guide",
    vendor: "Dot",
    topics: ["architecture", "TMF 641", "subscriber lifecycle", "inventory", "notifications"],
    summary: "Sanitized architecture and business-flow index for the BSS boundary, gateway, SOM, and downstream OSS systems.",
    sensitivity: "owner-only",
  },
  {
    id: "plan-provisioning-field-reference",
    title: "Plan Provisioning Field Reference",
    sourceType: "field-reference",
    vendor: "Dot",
    topics: ["PLAN_PROVISIONING", "catalog", "recurring plans", "one-time plans", "idempotency"],
    summary: "Field-level implementation checklist for validating TMF 641 plan-provisioning orders against the catalog.",
    sensitivity: "owner-only",
  },
  {
    id: "kloudville-tmf641-request-samples",
    title: "Kloudville TMF 641 Request Reference",
    sourceType: "api-reference",
    vendor: "Kloudville",
    topics: ["TMF 641", "service orders", "correlation", "callbacks", "validation"],
    summary: "Redacted request-shape index for Kloudville service-order orchestration; values and examples are intentionally omitted.",
    sensitivity: "owner-only",
  },
  {
    id: "boss-gateway-integration",
    title: "BOSS Gateway Integration Reference",
    sourceType: "api-reference",
    vendor: "BOSS gateway",
    topics: ["tenant scoping", "resource inventory", "port-in", "port-out", "async notifications"],
    summary: "Sanitized inventory of gateway capabilities and integration boundaries. Consult the controlled source for contract details.",
    sensitivity: "owner-only",
  },
  {
    id: "bss-oss-migration-program",
    title: "BSS/OSS Migration Program Checklist",
    sourceType: "migration-plan",
    vendor: "Dot",
    topics: ["environments", "catalog readiness", "SOM", "mediation", "reconciliation", "cutover"],
    summary: "Sequencing aid for environment readiness, catalog mapping, provisioning rehearsals, observability, and rollback.",
    sensitivity: "owner-only",
  },
];

export function getBossKnowledgeDocument(id: string): BossKnowledgeDocument | undefined {
  return BOSS_KNOWLEDGE_DOCUMENTS.find((document) => document.id === id);
}

/** Shared marker used to keep BOSS material private inside the generic CMS. */
export function isOwnerOnlyCmsArticle(article: any): boolean {
  if (!article) return false;
  const origin = String(article.origin || "").toLowerCase();
  const category = String(article.category || article.categorySlug || "").toLowerCase();
  const tags = Array.isArray(article.tags)
    ? article.tags.map((tag: unknown) => String(tag).toLowerCase())
    : [];
  const sensitivity = String(article.sensitivity || article.access || "").toLowerCase();
  return origin === "boss-private" ||
    category === "boss" ||
    category === "bss" ||
    category === "bss-oss" ||
    tags.includes("boss-private") ||
    sensitivity === "owner-only";
}

/**
 * Filename quarantine for uploaded BOSS/Kloudville/BSS/OSS source material.
 * This intentionally errs on the side of quarantine: a document can be
 * reintroduced only through a separately reviewed, sanitized reference.
 */
const PRIVATE_KNOWLEDGE_FILENAME_RE =
  /(?:boss|kloudville|bss(?:[+_-]?oss)?|tmf[_ -]?641|plan[_ -]?provisioning|service[_ -]?ordering|order[_ -]?(?:validations?|states?)|kv[_ -].*plan|simple[_ -]?gantt|checklist[_ -]?gantt|melissa)/i;

export function isPrivateKnowledgeFilename(filename: string): boolean {
  return typeof filename === "string" && PRIVATE_KNOWLEDGE_FILENAME_RE.test(filename);
}

export function canReadPrivateKnowledge(role: string | undefined, value: unknown): boolean {
  return !isOwnerOnlyCmsArticle(value) || role === "owner";
}
