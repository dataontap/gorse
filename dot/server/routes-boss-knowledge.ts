import { Router } from "express";
import { requireOwner } from "./middleware/auth";
import { BOSS_KNOWLEDGE_DOCUMENTS, getBossKnowledgeDocument } from "./boss-knowledge";

/**
 * Owner-only surface for the uploaded BOSS/Kloudville corpus.
 *
 * Keep this router separate from generic CMS routes. The response is a
 * sanitized index only; the original uploads are never mounted or streamed.
 */
export const bossKnowledgeRouter = Router();
bossKnowledgeRouter.use(requireOwner);

bossKnowledgeRouter.get("/", (_req, res) => {
  res.json({
    data: BOSS_KNOWLEDGE_DOCUMENTS,
    meta: { count: BOSS_KNOWLEDGE_DOCUMENTS.length, sensitivity: "owner-only" },
  });
});

bossKnowledgeRouter.get("/:id", (req, res) => {
  const document = getBossKnowledgeDocument(req.params.id);
  if (!document) return res.status(404).json({ error: "BOSS knowledge reference not found" });
  res.json({ data: document });
});
