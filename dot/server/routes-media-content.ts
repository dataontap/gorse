import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { storage } from "./storage";
import { requireAuth, requireAdmin, getEffectiveRole } from "./middleware/auth";
import { mediaGenerators, clarifyMediaPrompt } from "./ai-media";
import { MEDIA_ASSET_TYPES, type MediaAssetType } from "@shared/schema";
import { assetFileAvailable, deleteAssetDir, readAssetFileWithFallback } from "./media-storage";
import path from "path";
import { roleCanViewWalkthroughAudience } from "./walkthrough-route-map";

const RETENTION_DAYS = 30;

const AI_GATEWAY_NOT_CONFIGURED_MESSAGE =
  "AI gateway not configured. Set AI_INTEGRATIONS_GEMINI_API_KEY, AI_INTEGRATIONS_GEMINI_BASE_URL, AI_INTEGRATIONS_OPENAI_API_KEY, and AI_INTEGRATIONS_OPENAI_BASE_URL in the deployment environment (re-run the Replit AI integration setup).";

function aiGatewayMissing(mediaType?: MediaAssetType): boolean {
  const geminiMissing = !process.env.AI_INTEGRATIONS_GEMINI_API_KEY || !process.env.AI_INTEGRATIONS_GEMINI_BASE_URL;
  const openaiMissing = !process.env.AI_INTEGRATIONS_OPENAI_API_KEY || !process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  // Audio uses OpenAI for TTS but the chat clarifier and the optional
  // narration-script-from-prompt path both call Gemini, so audio needs
  // both providers configured to surface a friendly preflight error
  // instead of a runtime failure mid-conversation.
  if (mediaType === "audio") return openaiMissing || geminiMissing;
  if (mediaType === "video") return geminiMissing || openaiMissing;
  return geminiMissing;
}

function errorMessageOf(error: any, fallback: string): string {
  if (!error) return fallback;
  if (typeof error === "string") return error;
  const msg = error.message;
  if (typeof msg === "string" && msg.trim().length > 0) return msg;
  if (typeof error.name === "string" && error.name.trim().length > 0) {
    return error.toString?.() || error.name;
  }
  try {
    const s = JSON.stringify(error);
    if (s && s !== "{}") return s;
  } catch {}
  return fallback;
}

function providerForType(mediaType: MediaAssetType): string {
  switch (mediaType) {
    case "audio": return "openai-gpt-audio";
    case "video": return "openai-gpt-audio+gemini-flash-image+ffmpeg";
    case "image": return "gemini-flash-image";
    case "presentation":
    case "flashcards":
      return "gemini-flash";
    default: {
      const _exhaustive: never = mediaType;
      throw new Error(`Unsupported media type: ${String(_exhaustive)}`);
    }
  }
}

export function getRetentionExpiry(): Date {
  const d = new Date();
  d.setDate(d.getDate() + RETENTION_DAYS);
  return d;
}

const BRAND_THEME_VALUES = ["default", "oxio", "oxion"] as const;
const brandThemeSchema = z.enum(BRAND_THEME_VALUES).optional();

const UI_LANGUAGE_VALUES = ["en", "es", "fr"] as const;
const languageSchema = z.enum(UI_LANGUAGE_VALUES).optional();

const chatSchema = z.object({
  mediaType: z.enum(MEDIA_ASSET_TYPES),
  conversation: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string(),
  })).min(1),
  brandTheme: brandThemeSchema,
  language: languageSchema,
});

const generateSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().optional(),
  prompt: z.string().min(1),
  mediaType: z.enum(MEDIA_ASSET_TYPES),
  generationParams: z.record(z.any()).optional(),
  brandTheme: brandThemeSchema,
  language: languageSchema,
});

function applyRoamFor(brandTheme: typeof BRAND_THEME_VALUES[number] | undefined): boolean {
  return brandTheme === "oxion";
}

function localeFromUiLanguage(language?: string): string | undefined {
  if (language === "es") return "es-MX";
  if (language === "en" || language === "fr" || !language) return "en-US";
  return undefined;
}

function isPlaceholderRequest(prompt: string) {
  return /one pager|one-pager|one pager about|produce one pager/i.test(prompt);
}

function describeZodError(error: z.ZodError) {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function shouldRejectImagePrompt(prompt: string) {
  return isPlaceholderRequest(prompt) || /chart between systems/i.test(prompt);
}

export const adminMediaContentRouter = Router();
adminMediaContentRouter.use(requireAuth, requireAdmin);

adminMediaContentRouter.post("/chat", async (req: Request, res: Response) => {
  try {
    const body = chatSchema.parse(req.body);
    if (aiGatewayMissing(body.mediaType)) {
      return res.status(503).json({ message: AI_GATEWAY_NOT_CONFIGURED_MESSAGE });
    }
    const result = await clarifyMediaPrompt(body.mediaType, body.conversation, {
      applyRoam: applyRoamFor(body.brandTheme),
      language: localeFromUiLanguage(body.language),
    });
    res.json(result);
  } catch (error: any) {
    const isValidation = error instanceof z.ZodError;
    const status = isValidation ? 400 : 500;
    const message = isValidation
      ? describeZodError(error)
      : errorMessageOf(error, "Chat failed");
    console.error("[media-content] chat failed:", error?.stack || error);
    res.status(status).json({ message });
  }
});

adminMediaContentRouter.post("/generate", async (req: Request, res: Response) => {
  try {
    const body = generateSchema.parse(req.body);
    if (body.mediaType === "image" && shouldRejectImagePrompt(body.prompt)) {
      return res.status(400).json({
        message: "Please describe the visual layout, colors, and imagery instead of asking for a document-style one-pager or chart.",
      });
    }
    if (aiGatewayMissing(body.mediaType)) {
      return res.status(503).json({ message: AI_GATEWAY_NOT_CONFIGURED_MESSAGE });
    }
    const userId = (req.user as any)?.id;
    const applyRoam = applyRoamFor(body.brandTheme);
    const locale = localeFromUiLanguage(body.language);

    const persistedParams: Record<string, any> = {
      ...(body.generationParams ?? {}),
      brandTheme: body.brandTheme ?? "default",
      applyRoam,
      language: locale,
    };

    const asset = await storage.createMediaAsset({
      title: body.title,
      description: body.description ?? null,
      prompt: body.prompt,
      mediaType: body.mediaType,
      provider: providerForType(body.mediaType),
      status: "generating",
      generationParams: persistedParams,
      isPublished: false,
      createdByUserId: userId ?? null,
      expiresAt: getRetentionExpiry(),
    } as any);

    res.status(202).json(asset);

    // Run generation in background
    (async () => {
      try {
        const generator = mediaGenerators[body.mediaType as MediaAssetType];
        const result = await generator(asset.id, {
          prompt: body.prompt,
          ...persistedParams,
        });
        await storage.updateMediaAsset(asset.id, {
          status: "ready",
          provider: result.provider,
          storageKey: result.storageKey,
          mimeType: result.mimeType,
          thumbnailKey: result.thumbnailKey ?? null,
          durationSeconds: result.durationSeconds ?? null,
          sizeBytes: result.sizeBytes ?? null,
        } as any);
      } catch (err: any) {
        console.error(`[media] generation failed for ${asset.id}:`, err);
        await storage.updateMediaAsset(asset.id, {
          status: "failed",
          errorMessage: errorMessageOf(err, "Generation failed"),
        } as any);
      }
    })();
  } catch (error: any) {
    if (!res.headersSent) {
      const isValidation = error instanceof z.ZodError;
      const status = isValidation ? 400 : 500;
      const message = isValidation
        ? describeZodError(error)
        : errorMessageOf(error, "Generation failed");
      console.error("[media-content] generate failed:", error?.stack || error);
      res.status(status).json({ message });
    }
  }
});

adminMediaContentRouter.get("/", async (req: Request, res: Response) => {
  const assets = await storage.listMediaAssetsAdmin({
    mediaType: req.query.mediaType as string | undefined,
    status: req.query.status as string | undefined,
    search: req.query.search as string | undefined,
  });
  res.json(assets);
});

adminMediaContentRouter.get("/:id", async (req: Request, res: Response) => {
  const asset = await storage.getMediaAsset(req.params.id);
  if (!asset) return res.status(404).json({ message: "Not found" });
  res.json(asset);
});

adminMediaContentRouter.post("/:id/publish", async (req: Request, res: Response) => {
  const asset = await storage.getMediaAsset(req.params.id);
  if (!asset) return res.status(404).json({ message: "Not found" });
  if (asset.status !== "ready") {
    return res.status(400).json({ message: "Asset must be ready before publishing" });
  }
  const updated = await storage.updateMediaAsset(asset.id, {
    isPublished: true,
    publishedAt: new Date(),
  } as any);
  res.json(updated);
});

adminMediaContentRouter.post("/:id/unpublish", async (req: Request, res: Response) => {
  const asset = await storage.getMediaAsset(req.params.id);
  if (!asset) return res.status(404).json({ message: "Not found" });
  const updated = await storage.updateMediaAsset(asset.id, {
    isPublished: false,
    publishedAt: null,
  } as any);
  res.json(updated);
});

adminMediaContentRouter.post("/:id/retry", async (req: Request, res: Response) => {
  const asset = await storage.getMediaAsset(req.params.id);
  if (!asset) return res.status(404).json({ message: "Not found" });
  if (asset.status !== "failed") {
    return res.status(400).json({ message: "Only failed assets can be retried" });
  }
  const mediaType = asset.mediaType as MediaAssetType;
  if (aiGatewayMissing(mediaType)) {
    return res.status(503).json({ message: AI_GATEWAY_NOT_CONFIGURED_MESSAGE });
  }
  if (!asset.prompt) {
    return res.status(400).json({ message: "Asset is missing the original prompt" });
  }

  const updated = await storage.updateMediaAsset(asset.id, {
    status: "generating",
    errorMessage: null,
  } as any);

  res.status(202).json(updated);

  (async () => {
    try {
      const generator = mediaGenerators[mediaType];
      const persistedParams = (asset.generationParams as Record<string, any>) || {};
      const result = await generator(asset.id, {
        prompt: asset.prompt,
        ...persistedParams,
        applyRoam: persistedParams.applyRoam,
      });
      await storage.updateMediaAsset(asset.id, {
        status: "ready",
        provider: result.provider,
        storageKey: result.storageKey,
        mimeType: result.mimeType,
        thumbnailKey: result.thumbnailKey ?? null,
        durationSeconds: result.durationSeconds ?? null,
        sizeBytes: result.sizeBytes ?? null,
        errorMessage: null,
      } as any);
    } catch (err: any) {
      console.error(`[media] retry failed for ${asset.id}:`, err);
      await storage.updateMediaAsset(asset.id, {
        status: "failed",
        errorMessage: errorMessageOf(err, "Generation failed"),
      } as any);
    }
  })();
});

adminMediaContentRouter.delete("/:id", async (req: Request, res: Response) => {
  const asset = await storage.getMediaAsset(req.params.id);
  if (!asset) return res.status(404).json({ message: "Not found" });
  deleteAssetDir(asset.id);
  await storage.deleteMediaAsset(asset.id);
  res.json({ success: true });
});

// Public router (any signed-in user)
export const publicMediaRouter = Router();
publicMediaRouter.use(requireAuth);

publicMediaRouter.get("/", async (req: Request, res: Response) => {
  const assets = await storage.listPublishedMediaAssets({
    mediaType: req.query.mediaType as string | undefined,
    search: req.query.search as string | undefined,
  });
  // Owner-only assets must not leak title/description/existence to other
  // roles via the list endpoint, even though detail/thumbnail/file are
  // already 403-gated below.
  const role = getEffectiveRole(req);
  const isOwner = role === "owner";
  const isStaff = role === "owner" || role === "admin";
  const visible = assets.filter(
    (a) =>
      (isOwner || !isOwnerOnlyAsset(a)) &&
      (isStaff || !isAdminOnlyAsset(a)) &&
      !isWalkthroughAudienceRestricted(a, role),
  );
  res.json(visible);
});

// Some seeded assets (e.g. the security audit and threat model documents) are
// flagged owner-only via `generationParams.ownerOnly`. They are filtered out
// of the Library list endpoint for non-owners and the metadata, thumbnail,
// and file endpoints all refuse non-owner callers with a 403, so neither the
// existence nor the contents of these assets leak below the owner role.
function isOwnerOnlyAsset(asset: { generationParams?: unknown } | null | undefined): boolean {
  if (!asset || typeof asset !== "object") return false;
  const params = (asset as { generationParams?: unknown }).generationParams;
  if (!params || typeof params !== "object") return false;
  return (params as Record<string, unknown>).ownerOnly === true;
}

function refuseIfOwnerOnly(req: Request, res: Response, asset: { generationParams?: unknown } | null | undefined): boolean {
  if (isOwnerOnlyAsset(asset) && getEffectiveRole(req) !== "owner") {
    res.status(403).json({ message: "Owner access required" });
    return true;
  }
  // Walkthrough capture footage (Task #766) records admin screens and may
  // include operational data, so it is flagged `generationParams.adminOnly`
  // and served only to Admins/Owners — never to subscribers or agents.
  if (isAdminOnlyAsset(asset)) {
    const role = getEffectiveRole(req);
    if (role !== "owner" && role !== "admin") {
      res.status(403).json({ message: "Admin access required" });
      return true;
    }
  }
  // Apply exactly the same audience matrix as the Help Center. This prevents
  // one staff audience from reading another audience's capture directly.
  if (isWalkthroughAudienceRestricted(asset, getEffectiveRole(req) || "user")) {
    res.status(403).json({ message: "Walkthrough audience access required" });
    return true;
  }
  return false;
}

/**
 * Publishing a walkthrough article stamps `generationParams.walkthroughAudience`
 * with the article's audience. Audience "all" is viewable by any signed-in
 * user, and targeted audiences use the shared role/audience authorization
 * matrix also used by routes-help-articles.
 */
function isWalkthroughAudienceRestricted(
  asset: { generationParams?: unknown } | null | undefined,
  role: string | undefined,
): boolean {
  if (!asset || typeof asset !== "object") return false;
  const params = (asset as { generationParams?: unknown }).generationParams;
  if (!params || typeof params !== "object") return false;
  const audience = (params as Record<string, unknown>).walkthroughAudience;
  if (typeof audience !== "string") return false;
  return !roleCanViewWalkthroughAudience(role || "user", audience);
}

function isAdminOnlyAsset(asset: { generationParams?: unknown } | null | undefined): boolean {
  if (!asset || typeof asset !== "object") return false;
  const params = (asset as { generationParams?: unknown }).generationParams;
  if (!params || typeof params !== "object") return false;
  return (params as Record<string, unknown>).adminOnly === true;
}

publicMediaRouter.get("/:id", async (req: Request, res: Response) => {
  const asset = await storage.getMediaAsset(req.params.id);
  if (!asset || !asset.isPublished || asset.status !== "ready" || (asset.expiresAt && asset.expiresAt <= new Date())) {
    return res.status(404).json({ message: "Not found" });
  }
  if (refuseIfOwnerOnly(req, res, asset)) return;
  res.json(asset);
});

publicMediaRouter.get("/:id/thumbnail", async (req: Request, res: Response) => {
  const asset = await storage.getMediaAsset(req.params.id);
  const canPreview = ["admin", "owner"].includes(getEffectiveRole(req) || "");
  if (!asset || (!asset.isPublished && !canPreview) || asset.status !== "ready" || !asset.thumbnailKey || (asset.expiresAt && asset.expiresAt <= new Date())) {
    return res.status(404).json({ message: "Not found" });
  }
  if (refuseIfOwnerOnly(req, res, asset)) return;
  const blob = await readAssetFileWithFallback(asset.thumbnailKey);
  if (!blob) {
    return res.status(404).json({ message: "Thumbnail missing" });
  }
  res.setHeader("Content-Type", blob.mimeType || "image/jpeg");
  res.setHeader("Cache-Control", "private, no-store");
  res.end(blob.buffer);
});

function extensionForAsset(asset: { mediaType: string; mimeType?: string | null; storageKey?: string | null }): string {
  const mime = (asset.mimeType || "").toLowerCase();
  // Markdown is reused by the seeded owner-only security documents which are
  // stored under mediaType="presentation" but with a text/markdown blob, so we
  // honor the mime type before falling into the per-type defaults below.
  if (mime.includes("markdown")) return "md";
  switch (asset.mediaType) {
    case "video":
      if (mime.includes("webm")) return "webm";
      if (mime.includes("quicktime")) return "mov";
      return "mp4";
    case "audio":
      if (mime.includes("wav")) return "wav";
      if (mime.includes("ogg")) return "ogg";
      if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
      return "mp3";
    case "image": {
      if (mime.includes("png")) return "png";
      if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
      if (mime.includes("webp")) return "webp";
      if (mime.includes("gif")) return "gif";
      const ext = asset.storageKey ? path.extname(asset.storageKey).replace(/^\./, "") : "";
      return ext || "png";
    }
    case "presentation":
    case "flashcards":
      return "json";
    default:
      return "bin";
  }
}

function safeFilenameStem(title: string): string {
  const cleaned = (title || "asset")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return cleaned || "asset";
}

publicMediaRouter.get("/:id/file", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "private, no-store");
  const asset = await storage.getMediaAsset(req.params.id);
  const canPreview = ["admin", "owner"].includes(getEffectiveRole(req) || "");
  if (!asset || (!asset.isPublished && !canPreview) || asset.status !== "ready" || !asset.storageKey || (asset.expiresAt && asset.expiresAt <= new Date())) {
    return res.status(404).json({ message: "Not found" });
  }
  if (refuseIfOwnerOnly(req, res, asset)) return;
  const blob = await readAssetFileWithFallback(asset.storageKey);
  if (!blob) {
    return res.status(404).json({ message: "File missing" });
  }
  res.setHeader("Content-Type", asset.mimeType || blob.mimeType || "application/octet-stream");
  const isDownload = req.query.download === "1" || req.query.download === "true";
  const disposition = isDownload ? "attachment" : "inline";
  const filename = isDownload
    ? `${safeFilenameStem(asset.title)}.${extensionForAsset(asset)}`
    : path.basename(asset.storageKey);
  res.setHeader("Content-Disposition", `${disposition}; filename="${filename}"`);
  res.end(blob.buffer);
});
