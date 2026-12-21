import type { Request } from "express";
import { getEffectiveRole } from "./middleware/auth";
import { isOwnerOnlyCmsArticle } from "./boss-knowledge";
import { websiteDraftSchema, type WebsiteDraft } from "@shared/public-website";
import { websiteLandingFields } from "@shared/website-builtins";

export function canManageWebsite(req: Request): boolean {
  const role = getEffectiveRole(req);
  return !!req.isAuthenticated?.() && (role === "admin" || role === "owner") &&
    !(req as any).brandAccess?.scoped;
}

export function eligibleWebsiteSource(source: any): boolean {
  return !!source && !isOwnerOnlyCmsArticle(source) &&
    !source.origin?.toLowerCase().includes("walkthrough") &&
    !source.walkthrough && !source.videoAssetId &&
    !/@walkthrough-|\/api\/media\/|\/uploads\/|boss-private/i.test(JSON.stringify(source));
}

export function eligibleWebsiteAsset(asset: any, now = new Date()): boolean {
  if (!asset || asset.status !== "ready" || !asset.storageKey) return false;
  if (asset.expiresAt && new Date(asset.expiresAt) <= now) return false;
  const params = asset.generationParams || {};
  if (params.ownerOnly || params.adminOnly || params.walkthroughAudience ||
      /walkthrough|boss|private|internal|security-audit|threat-model/i.test(JSON.stringify(params))) return false;
  // Generated assets only: unclassified legacy/seeded material cannot be
  // reclassified as public merely by attaching it to a page.
  return !!asset.createdByUserId && !!asset.expiresAt &&
    ["image", "audio", "video", "presentation", "flashcards"].includes(asset.mediaType);
}

export function parseWebsiteDraft(input: unknown): WebsiteDraft {
  const draft = websiteDraftSchema.parse(input);
  if (!draft.content.trim() && !draft.pageFields) throw new Error("A page needs content");
  if (draft.placement === "developer" && !draft.section) throw new Error("Choose a Developer section");
  // Public content is text with separately reviewed links/assets. No private
  // embed syntax or executable HTML can be imported as an accidental dependency.
  const text = `${draft.title}\n${draft.summary}\n${draft.content}\n${draft.downloadText}\n${JSON.stringify(draft.gitDetails || {})}\n${JSON.stringify(draft.pageFields || {})}`;
  if (/@walkthrough-|\/api\/media\/|\/uploads\/|<script\b|<iframe\b|javascript:|data:text\/html|-----BEGIN .*PRIVATE KEY-----|\b(?:sk_live_|sk_test_)[A-Za-z0-9]+/i.test(text)) {
    throw new Error("Remove internal embeds, executable content or credentials before saving a public draft");
  }
  return draft;
}

export function validateWebsitePageFields(draft: WebsiteDraft, builtinKey?: string | null) {
  const fields = builtinKey ? websiteLandingFields[builtinKey] : undefined;
  if (!fields) {
    if (draft.pageFields) throw new Error("Page fields belong to built-in landing pages");
    return;
  }
  // Older saved revisions predate fields marked optional (for example the
  // site-wide tagline). Keep those exact revisions valid; the renderer
  // supplies the default.
  if (!draft.pageFields || Object.keys(draft.pageFields).some(key => !fields.some(field => field.key === key)) ||
      fields.some(field => !(field.optional && draft.pageFields?.[field.key] === undefined) &&
        typeof draft.pageFields?.[field.key] !== "string")) {
    throw new Error("Keep all built-in page fields");
  }
  for (const field of fields) {
    if (field.kind !== "url") continue;
    const url = draft.pageFields[field.key];
    if (url === undefined && field.optional) continue;
    // Local public website destinations only. No open redirects, credentials,
    // encoded slashes, query parameters or protected operational destinations.
    if (!/^\/website(?:\/(?:articles(?:\/[a-z0-9-]+)?|developers(?:\/[a-z0-9-]+)?|support))?\/?$/.test(url)) {
      throw new Error("Use a public /website destination for page buttons");
    }
  }
}

export const websiteMimeTypes = new Set([
  "image/png", "image/jpeg", "image/webp", "image/gif",
  "audio/wav", "audio/x-wav", "audio/mpeg", "audio/ogg",
  "video/mp4", "video/webm", "application/json",
]);

export function sanitizeWebsiteJson(buffer: Buffer, mediaType: string): Buffer {
  const data = JSON.parse(buffer.toString("utf8"));
  const cleanText = (value: unknown) => {
    if (typeof value !== "string" || value.length > 20000) throw new Error("Invalid media text");
    return value;
  };
  if (mediaType === "presentation" && Array.isArray(data.slides) && data.slides.length <= 100) {
    return Buffer.from(JSON.stringify({ slides: data.slides.map((s: any) => ({
      title: cleanText(s.title), bullets: Array.isArray(s.bullets) ? s.bullets.map(cleanText) : [],
    })) }));
  }
  if (mediaType === "flashcards" && Array.isArray(data.cards) && data.cards.length <= 100) {
    return Buffer.from(JSON.stringify({ cards: data.cards.map((c: any) => ({
      front: cleanText(c.front), back: cleanText(c.back),
    })) }));
  }
  throw new Error("Only reviewed slides and flashcards JSON can be published");
}
