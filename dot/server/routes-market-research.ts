import {optionalClient} from "./optional-client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "@shared/db";
import { eq, desc, and, sql, gte, lte } from "drizzle-orm";
import { GoogleGenAI } from "@google/genai";
import { requireAuth, requireAdmin } from "./middleware/auth";
import {
  marketResearchArticles,
  insertMarketResearchArticleSchema,
  MARKET_RESEARCH_CATEGORIES,
  MARKET_RESEARCH_STATUSES,
  type MarketResearchCategory,
  type MarketResearchArticle,
} from "@shared/schema";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

function aiAvailable(): boolean {
  return Boolean(process.env.AI_INTEGRATIONS_GEMINI_API_KEY && process.env.AI_INTEGRATIONS_GEMINI_BASE_URL);
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80) || `article-${Date.now()}`;
}

async function ensureUniqueSlug(base: string, ignoreId?: string): Promise<string> {
  let candidate = base;
  let n = 1;
  while (true) {
    const [row] = await db
      .select({ id: marketResearchArticles.id })
      .from(marketResearchArticles)
      .where(eq(marketResearchArticles.slug, candidate))
      .limit(1);
    if (!row || row.id === ignoreId) return candidate;
    n += 1;
    candidate = `${base}-${n}`;
  }
}

const listQuerySchema = z.object({
  category: z.enum(MARKET_RESEARCH_CATEGORIES).optional(),
  status: z.enum(MARKET_RESEARCH_STATUSES).optional(),
  market: z.enum(["us", "mx", "both", "all"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  search: z.string().optional(),
});

export const marketResearchRouter = Router();
marketResearchRouter.use(requireAuth, requireAdmin);

marketResearchRouter.get("/", async (req: Request, res: Response) => {
  try {
    const q = listQuerySchema.parse(req.query);
    const conds: any[] = [];
    if (q.category) conds.push(eq(marketResearchArticles.category, q.category));
    if (q.status) conds.push(eq(marketResearchArticles.status, q.status));
    if (q.market === "us") conds.push(gte(marketResearchArticles.usRelevance, 1));
    else if (q.market === "mx") conds.push(gte(marketResearchArticles.mxRelevance, 1));
    else if (q.market === "both") {
      conds.push(gte(marketResearchArticles.usRelevance, 1));
      conds.push(gte(marketResearchArticles.mxRelevance, 1));
    }
    if (q.from) {
      const d = new Date(q.from);
      if (!isNaN(d.getTime())) conds.push(gte(marketResearchArticles.createdAt, d));
    }
    if (q.to) {
      const d = new Date(q.to);
      if (!isNaN(d.getTime())) conds.push(lte(marketResearchArticles.createdAt, d));
    }
    if (q.search) {
      conds.push(sql`(${marketResearchArticles.title} ILIKE ${"%" + q.search + "%"} OR ${marketResearchArticles.snippet} ILIKE ${"%" + q.search + "%"})`);
    }
    const rows = await db
      .select()
      .from(marketResearchArticles)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(marketResearchArticles.publishedAt), desc(marketResearchArticles.createdAt));
    res.json(rows);
  } catch (err: any) {
    res.status(400).json({ error: err.message || "Failed to list articles" });
  }
});

marketResearchRouter.get("/:id", async (req: Request, res: Response) => {
  const [row] = await db
    .select()
    .from(marketResearchArticles)
    .where(eq(marketResearchArticles.id, req.params.id));
  if (!row) return res.status(404).json({ error: "Not found" });
  res.json(row);
});

marketResearchRouter.post("/", async (req: Request, res: Response) => {
  try {
    const parsed = insertMarketResearchArticleSchema.parse(req.body);
    const slug = await ensureUniqueSlug(parsed.slug || slugify(parsed.title));
    const [row] = await db
      .insert(marketResearchArticles)
      .values({
        ...parsed,
        slug,
        tags: parsed.tags ?? [],
        usRelevance: parsed.usRelevance ?? 0,
        mxRelevance: parsed.mxRelevance ?? 0,
        status: parsed.status ?? "draft",
        publishedAt: parsed.status === "published" ? new Date() : null,
      } as any)
      .returning();
    res.status(201).json(row);
  } catch (err: any) {
    res.status(400).json({ error: err.message || "Failed to create article" });
  }
});

marketResearchRouter.patch("/:id", async (req: Request, res: Response) => {
  try {
    const parsed = insertMarketResearchArticleSchema.partial().parse(req.body);
    const updates: Record<string, any> = { ...parsed };
    if (parsed.slug) updates.slug = await ensureUniqueSlug(parsed.slug, req.params.id);
    if (parsed.status === "published") updates.publishedAt = new Date();
    if (parsed.status === "draft") updates.publishedAt = null;
    const [row] = await db
      .update(marketResearchArticles)
      .set(updates)
      .where(eq(marketResearchArticles.id, req.params.id))
      .returning();
    if (!row) return res.status(404).json({ error: "Not found" });
    res.json(row);
  } catch (err: any) {
    res.status(400).json({ error: err.message || "Failed to update article" });
  }
});

marketResearchRouter.delete("/:id", async (req: Request, res: Response) => {
  const result = await db
    .delete(marketResearchArticles)
    .where(eq(marketResearchArticles.id, req.params.id));
  res.json({ success: (result as any).rowCount > 0 });
});

marketResearchRouter.post("/:id/publish", async (req: Request, res: Response) => {
  const [row] = await db
    .update(marketResearchArticles)
    .set({ status: "published", publishedAt: new Date() })
    .where(eq(marketResearchArticles.id, req.params.id))
    .returning();
  if (!row) return res.status(404).json({ error: "Not found" });
  res.json(row);
});

marketResearchRouter.post("/:id/unpublish", async (req: Request, res: Response) => {
  const [row] = await db
    .update(marketResearchArticles)
    .set({ status: "draft", publishedAt: null })
    .where(eq(marketResearchArticles.id, req.params.id))
    .returning();
  if (!row) return res.status(404).json({ error: "Not found" });
  res.json(row);
});

const aiDraftSchema = z.object({
  url: z.string().url().optional(),
  topic: z.string().optional(),
}).refine((d) => !!(d.url || d.topic), { message: "Provide a url or topic" });

const AI_RESPONSE_SCHEMA_HINT = `Return ONLY a JSON object with these fields:
{
  "title": string (max 120 chars, headline-style),
  "snippet": string (max 280 chars, one-sentence summary),
  "body": string (3-5 short paragraphs, plain text),
  "category": one of ${JSON.stringify(MARKET_RESEARCH_CATEGORIES)},
  "tags": array of 1-5 short topical tags,
  "usRelevance": integer 0-5 (how relevant to the US telecom market),
  "mxRelevance": integer 0-5 (how relevant to the Mexico telecom market),
  "sourceName": string (publication or organization, optional)
}`;

async function generateDraft(input: { url?: string; topic?: string }): Promise<any> {
  const prompt = `You are a senior telecom market analyst curating short news-style research items for an admin portal.
${input.url ? `Source URL: ${input.url}` : ""}
${input.topic ? `Topic prompt: ${input.topic}` : ""}

Write a concise, factual research summary suitable for a "Today in Telecom" feed. Focus on telecom industry happenings (wireless plans, devices, accessories, terrestrial connectivity, satellite, telecom industry overview, AI). Score relevance to the US and Mexico markets independently from 0 (not relevant) to 5 (highly relevant).

${AI_RESPONSE_SCHEMA_HINT}

Respond with valid JSON only, no markdown.`;

  const result = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: [{ role: "user", parts: [{ text: prompt }] }],
  });
  const raw = (result.text || "").trim().replace(/```json\n?/gi, "").replace(/```/g, "").trim();
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("AI did not return JSON");
  const parsed = JSON.parse(match[0]);
  if (!MARKET_RESEARCH_CATEGORIES.includes(parsed.category)) {
    parsed.category = "telecom_overview";
  }
  parsed.usRelevance = Math.max(0, Math.min(5, Math.round(Number(parsed.usRelevance) || 0)));
  parsed.mxRelevance = Math.max(0, Math.min(5, Math.round(Number(parsed.mxRelevance) || 0)));
  if (!Array.isArray(parsed.tags)) parsed.tags = [];
  return parsed;
}

marketResearchRouter.post("/ai-draft", async (req: Request, res: Response) => {
  if (!aiAvailable()) {
    return res.status(503).json({ error: "AI gateway not configured. Set AI_INTEGRATIONS_GEMINI_API_KEY and AI_INTEGRATIONS_GEMINI_BASE_URL." });
  }
  try {
    const input = aiDraftSchema.parse(req.body);
    const draft = await generateDraft(input);
    res.json({
      title: draft.title || "",
      snippet: draft.snippet || "",
      body: draft.body || "",
      category: draft.category,
      tags: draft.tags,
      usRelevance: draft.usRelevance,
      mxRelevance: draft.mxRelevance,
      sourceName: draft.sourceName || "",
      sourceUrl: input.url || "",
      slug: slugify(draft.title || input.topic || "ai-draft"),
    });
  } catch (err: any) {
    console.error("[market-research] AI draft failed:", err);
    res.status(500).json({ error: err.message || "AI draft failed" });
  }
});

const SEED_TOPICS = [
  { category: "wireless_plans", topic: "Recent wireless plan launches, pricing moves, or unlimited tier changes from major US and Mexico carriers" },
  { category: "devices", topic: "New smartphone, tablet, or wearable device launches relevant to telecom carriers" },
  { category: "accessories", topic: "eSIM, SIM card, router, or telecom accessory market trends" },
  { category: "terrestrial", topic: "Fiber, fixed-wireless access, or terrestrial broadband network expansions" },
  { category: "satellite", topic: "Direct-to-cell satellite, LEO constellations, and satellite-to-mobile telecom news" },
  { category: "telecom_overview", topic: "Telecom industry mergers, regulatory updates, spectrum auctions, or earnings highlights" },
  { category: "ai", topic: "AI applied to telecom: network operations, customer support, churn prediction, or generative AI in carrier products" },
];

export async function runDailyMarketResearchCuration(opts?: { count?: number }): Promise<{ created: number; skipped: number; errors: number }> {
  if (!aiAvailable()) {
    console.warn("[market-research] daily curation skipped — AI not configured");
    return { created: 0, skipped: SEED_TOPICS.length, errors: 0 };
  }
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const existingToday = await db
    .select({ id: marketResearchArticles.id })
    .from(marketResearchArticles)
    .where(and(
      eq(marketResearchArticles.generatedByAi, true),
      gte(marketResearchArticles.createdAt, todayStart),
    ));
  if (existingToday.length >= (opts?.count ?? SEED_TOPICS.length)) {
    return { created: 0, skipped: SEED_TOPICS.length, errors: 0 };
  }
  let created = 0, skipped = 0, errors = 0;
  const targets = SEED_TOPICS.slice(0, opts?.count ?? SEED_TOPICS.length);
  for (const seed of targets) {
    try {
      const draft = await generateDraft({ topic: seed.topic });
      const slug = await ensureUniqueSlug(slugify(draft.title));
      await db.insert(marketResearchArticles).values({
        title: draft.title,
        slug,
        snippet: draft.snippet,
        body: draft.body,
        category: draft.category || seed.category,
        tags: draft.tags || [],
        usRelevance: draft.usRelevance,
        mxRelevance: draft.mxRelevance,
        sourceName: draft.sourceName || "AI Curated",
        sourceUrl: null,
        status: "draft",
        generatedByAi: true,
      } as any);
      created++;
    } catch (err) {
      console.error(`[market-research] curate failed for ${seed.category}:`, err);
      errors++;
    }
  }
  return { created, skipped, errors };
}

marketResearchRouter.post("/curate-today", async (_req: Request, res: Response) => {
  try {
    const result = await runDailyMarketResearchCuration();
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Curation failed" });
  }
});

let curationTimer: NodeJS.Timeout | null = null;
export function scheduleMarketResearchCuration() {
  if (curationTimer) clearInterval(curationTimer);
  curationTimer = setInterval(() => {
    runDailyMarketResearchCuration().catch((e) => console.error("[market-research] scheduled curation error:", e));
  }, 24 * 60 * 60 * 1000);
  console.log("[market-research] daily auto-curation scheduled (every 24h)");
}
