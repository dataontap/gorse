import { Router } from "express";
import { requireAuth, requireAdmin } from "./middleware/auth";
import { ai } from "./replit_integrations/image/client";
import * as storage from "./storage";

export const cmsAiRouter = Router();

const TELECOM_CONTEXT = `You are an expert telecom knowledge base assistant for an MVNO (Mobile Virtual Network Operator) portal. 
You help authors write, improve, and suggest articles for a Help Center / Knowledge Base.
Topics include: SIM cards, eSIM, number porting, device setup, billing, data plans, voice/SMS, network coverage, 
APN settings, VoLTE/VoWiFi, roaming, IMEI, troubleshooting, account management, and telecom regulations.
Always write in clear, professional language suitable for a help center. Use Markdown formatting with proper headings, 
bullet points, numbered lists, and code blocks where appropriate.`;

cmsAiRouter.post("/suggest-topics", requireAdmin, async (req, res) => {
  try {
    const { existingTitles = [], category } = req.body;

    const existingContext = existingTitles.length > 0 
      ? `\n\nExisting articles (avoid duplicating these):\n${existingTitles.map((t: string) => `- ${t}`).join("\n")}`
      : "";

    const categoryHint = category ? `\nFocus on the "${category}" category.` : "";

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{
        role: "user",
        parts: [{ text: `${TELECOM_CONTEXT}${existingContext}${categoryHint}

Suggest 6 new help center article topics that would be valuable for MVNO customers and support agents. 
For each, provide:
1. A clear title
2. A one-sentence description  
3. A suggested category
4. The target audience (engineer, retail, support, or all)

Common search queries from telecom users include: "how to activate SIM", "check data usage", "port my number", 
"set up voicemail", "international roaming", "eSIM setup iPhone/Android", "APN settings", "billing explained".

Return as a JSON array with objects having: title, description, category, audience.
Only return valid JSON, no other text.` }]
      }],
      config: { maxOutputTokens: 2048 }
    });

    const text = response.text || "";
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    let suggestions: any[] = [];
    try {
      suggestions = jsonMatch ? JSON.parse(jsonMatch[0]) : [];
    } catch {
      console.warn("AI returned non-JSON suggestions, attempting line parse");
      suggestions = [];
    }

    res.json({ suggestions });
  } catch (error: any) {
    console.error("AI suggest-topics error:", error);
    res.status(500).json({ error: "Failed to generate suggestions", message: error.message });
  }
});

cmsAiRouter.post("/generate-content", requireAdmin, async (req, res) => {
  try {
    const { title, category, audience, description } = req.body;

    if (!title) {
      return res.status(400).json({ error: "Title is required" });
    }

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{
        role: "user",
        parts: [{ text: `${TELECOM_CONTEXT}

Write a comprehensive help center article with the following details:
- Title: ${title}
- Category: ${category || "General"}
- Target Audience: ${audience || "all"}
${description ? `- Additional context: ${description}` : ""}

Requirements:
- Write in Markdown format
- Start with a brief introduction paragraph (2-3 sentences)
- Use clear headings (## for main sections, ### for subsections)
- Include step-by-step instructions where relevant (numbered lists)
- Add helpful tips in blockquotes (> **Tip:** ...)
- Include a "Frequently Asked Questions" section at the end with 2-3 Q&As
- Use bold for important terms and inline code for technical values
- Keep language simple and accessible
- Include relevant telecom-specific details (e.g., APN settings, IMEI checks)
- Total length: 400-800 words

Do not include the title as an H1 heading (the system adds it automatically).
Return only the Markdown content, no other text.` }]
      }],
      config: { maxOutputTokens: 4096 }
    });

    const content = response.text || "";
    res.json({ content });
  } catch (error: any) {
    console.error("AI generate-content error:", error);
    res.status(500).json({ error: "Failed to generate content", message: error.message });
  }
});

cmsAiRouter.post("/refine-content", requireAdmin, async (req, res) => {
  try {
    const { content, title, instruction } = req.body;

    if (!content) {
      return res.status(400).json({ error: "Content is required" });
    }

    const refinementInstruction = instruction || "Improve clarity, structure, and completeness";

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{
        role: "user",
        parts: [{ text: `${TELECOM_CONTEXT}

You are refining an existing help center article.
${title ? `Article title: "${title}"` : ""}

Instruction: ${refinementInstruction}

Current content:
---
${content}
---

Improve the article following this instruction. Maintain the same general topic and structure but enhance:
- Grammar and clarity
- Proper Markdown formatting (headings, lists, bold, blockquotes)
- Completeness of information
- Professional tone suitable for a help center
- Add any missing relevant telecom details

Return only the improved Markdown content, no other text or explanations.` }]
      }],
      config: { maxOutputTokens: 4096 }
    });

    const refinedContent = response.text || "";
    res.json({ content: refinedContent });
  } catch (error: any) {
    console.error("AI refine-content error:", error);
    res.status(500).json({ error: "Failed to refine content", message: error.message });
  }
});

cmsAiRouter.post("/translate-content", requireAdmin, async (req, res) => {
  try {
    const { content, targetLang } = req.body;

    if (!content) {
      return res.status(400).json({ error: "Content is required" });
    }

    if (!targetLang || !["en", "es", "fr"].includes(targetLang)) {
      return res.status(400).json({ error: "Invalid target language" });
    }

    const langName = targetLang === "es" ? "Spanish" : targetLang === "fr" ? "French" : "English";

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{
        role: "user",
        parts: [{ text: `You are a professional translator for a telecom company.
Translate the following help center article content from its current language into ${langName}.

Requirements:
- Maintain all Markdown formatting (headings, bold, lists, links, blockquotes).
- Keep technical telecom terms accurate in the target language.
- Ensure the tone remains professional and helpful.
- Return ONLY the translated Markdown content, no other text.

Content to translate:
---
${content}
---` }]
      }],
      config: { maxOutputTokens: 4096 }
    });

    const translatedContent = response.text || "";
    res.json({ content: translatedContent });
  } catch (error: any) {
    console.error("AI translate-content error:", error);
    res.status(500).json({ error: "Failed to translate content", message: error.message });
  }
});
