import { Router, type Request } from "express";
import { z } from "zod";
import multer from "multer";
import path from "path";
import fs from "fs";
import {
  cmsArticleValidationSchema,
  cmsAssetValidationSchema,
  cmsWorkflowValidationSchema,
  cmsAuditLogValidationSchema,
  type CmsAuditLog
} from "@shared/schema";
import { getEffectiveRole, requireAuth, requireAdmin } from "./middleware/auth";
import * as storage from "./storage";
import { storage as storageObj } from "./storage";
import { getOperationalRecipients } from "./notification-targeting";
import {
  publishWalkthroughArticleWithMedia,
  relockWalkthroughMediaForArticle,
  unlockWalkthroughMediaForArticle,
} from "./walkthrough-articles";
import { roleCanViewWalkthroughAudience } from "./walkthrough-route-map";
import { isOwnerOnlyCmsArticle } from "./boss-knowledge";

export const cmsRouter = Router();

const uploadDir = path.join(process.cwd(), "uploads", "cms");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const uniqueName = `${Date.now()}-${Math.random().toString(36).slice(2)}${path.extname(file.originalname)}`;
      cb(null, uniqueName);
    }
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("image/") || file.mimetype.startsWith("video/")) {
      cb(null, true);
    } else {
      cb(new Error("Only image and video files are allowed"));
    }
  }
});

function getUserId(req: Request): string {
  return String(req.user!.id);
}

function getUserRole(req: Request): string {
  return getEffectiveRole(req) || "user";
}

function isAdminOrOwner(req: Request): boolean {
  const role = getUserRole(req);
  return role === "admin" || role === "owner";
}

function canReadCmsArticle(req: Request, article: any): boolean {
  const effectiveRole = getEffectiveRole(req) || "user";
  if (isOwnerOnlyCmsArticle(article)) return effectiveRole === "owner";
  if (effectiveRole === "admin" || effectiveRole === "owner") return true;

  if (article?.origin === "walkthrough") {
    return article.status === "published" &&
      roleCanViewWalkthroughAudience(effectiveRole, article.audienceRole || "all");
  }

  return article?.createdBy === getUserId(req) || article?.status === "published";
}

async function logCmsAction(
  req: Request,
  entityType: string,
  entityId: string,
  action: string,
  changesBefore?: any,
  changesAfter?: any
) {
  if (!req.user) return;
  const user = req.user;
  try {
    await storage.createCmsAuditLog({
      entityType: entityType as any,
      entityId,
      action: action as any,
      actorId: String(user.id),
      actorName: user.name || user.email,
      actorRole: user.role,
      changesBefore,
      changesAfter,
      metadata: {
        userAgent: req.get('user-agent'),
        endpoint: req.originalUrl,
        method: req.method
      },
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
  } catch (error) {
    console.error('Failed to log CMS action:', error);
  }
}

async function relockWalkthroughMediaBestEffort(articleId: string, action: string) {
  try {
    await relockWalkthroughMediaForArticle(articleId);
  } catch (err: any) {
    console.warn(`Failed to relock walkthrough media on ${action}:`, err?.message ?? err);
  }
}

// ======================
// File Upload Route
// ======================

cmsRouter.post("/upload", requireAuth, upload.single("file"), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }
    const fileUrl = `/uploads/cms/${req.file.filename}`;
    res.json({
      data: {
        url: fileUrl,
        name: req.file.originalname,
        type: req.file.mimetype,
        size: req.file.size
      }
    });
  } catch (error: any) {
    res.status(500).json({ error: "Upload failed", message: error.message });
  }
});

// ======================
// CMS Articles Routes
// ======================

cmsRouter.get("/articles", requireAuth, async (req, res) => {
  try {
    const { status, audienceRole, category, market, createdBy } = req.query;
    let articles = await storage.getCmsArticles({
      status: status as string,
      audienceRole: audienceRole as string,
      category: category as string,
      market: market as string,
      createdBy: createdBy as string
    });
    articles = articles.filter((article) => canReadCmsArticle(req, article));
    res.json({ data: articles, meta: { count: articles.length } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch articles", message: error.message });
  }
});

cmsRouter.get("/articles/search", requireAuth, async (req, res) => {
  try {
    const { q, audienceRole, category, status } = req.query;
    if (!q || typeof q !== 'string') {
      return res.status(400).json({ error: "Search query 'q' is required" });
    }
    let articles = await storage.searchCmsArticles(q, {
      audienceRole: audienceRole as string,
      category: category as string,
      status: status as string
    });
    articles = articles.filter((article) => canReadCmsArticle(req, article));
    res.json({ data: articles, meta: { count: articles.length, query: q } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to search articles", message: error.message });
  }
});

cmsRouter.get("/articles/by-role/:role", requireAuth, async (req, res) => {
  try {
    const { role } = req.params;
    if (!['engineer', 'retail', 'support', 'all'].includes(role)) {
      return res.status(400).json({ error: "Invalid role" });
    }
    let articles = await storage.getCmsArticlesByRole(role);
    articles = articles.filter((article) => canReadCmsArticle(req, article));
    res.json({ data: articles, meta: { count: articles.length, role } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch articles by role", message: error.message });
  }
});

cmsRouter.get("/articles/:id", requireAuth, async (req, res) => {
  try {
    const article = await storage.getCmsArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (!canReadCmsArticle(req, article)) {
      return res.status(403).json({ error: "You are not authorized to view this article" });
    }
    res.json({ data: article });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch article", message: error.message });
  }
});

cmsRouter.post("/articles", requireAuth, async (req, res) => {
  try {
    const rawBody = req.body;
    
    // Database CMS uses strings; Help Center has a separate bilingual model.
    // Accept a bilingual editor payload by choosing its English text, never
    // convert valid CMS strings into objects that the schema cannot accept.
    const payload = {
      ...rawBody,
      title: typeof rawBody.title === 'object' ? rawBody.title?.en : rawBody.title,
      content: typeof rawBody.content === 'object' ? rawBody.content?.en : rawBody.content,
      summary: typeof rawBody.summary === 'object' ? rawBody.summary?.en : rawBody.summary,
      market: rawBody.market || 'all',
      channel: rawBody.channel || 'help_center'
    };

    const validated = cmsArticleValidationSchema.parse(payload);
    if (isOwnerOnlyCmsArticle(validated) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    const article = await storage.createCmsArticle(validated, getUserId(req));
    if (!article) {
      throw new Error("Failed to create article in database");
    }
    await logCmsAction(req, "article", article.id, "create", null, article);
    res.status(201).json({ data: article });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      console.error("CMS Validation Error:", error.errors);
      return res.status(400).json({ error: "Validation failed", details: error.errors });
    }
    console.error("CMS Create Error:", error);
    res.status(500).json({ error: "Failed to create article", message: error.message });
  }
});

cmsRouter.patch("/articles/:id", requireAuth, async (req, res) => {
  try {
    const existingArticle = await storage.getCmsArticle(req.params.id);
    if (!existingArticle) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(existingArticle) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    
    const isAdmin = isAdminOrOwner(req);
    if (!isAdmin) {
      if (existingArticle.createdBy !== getUserId(req)) {
        return res.status(403).json({ error: "You can only edit your own articles" });
      }
      if (existingArticle.status !== "draft" && existingArticle.status !== "rejected") {
        return res.status(403).json({ error: "You can only edit articles in draft or rejected state" });
      }
    }
    
    const validated = cmsArticleValidationSchema.partial().parse(req.body);
    // Authorization must use the post-update classification. Otherwise an
    // admin can turn a normal article into a BOSS/private article in the same
    // PATCH request and bypass the pre-update guard above.
    const mergedArticle = { ...existingArticle, ...validated };
    if (isOwnerOnlyCmsArticle(mergedArticle) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    
    // Non-admins forced back to draft on edit. Admins can set any status.
    if (!isAdmin) {
      validated.status = "draft";
    }

    const isWalkthrough = (existingArticle as any).origin === "walkthrough";
    const willBePublished =
      validated.status === "published" ||
      (validated.status === undefined && existingArticle.status === "published");
    const publishingViaPatch = isWalkthrough &&
      existingArticle.status !== "published" &&
      validated.status === "published";

    // Close broad access before changing any published walkthrough metadata.
    // This is deliberately done before the article write: an update or
    // subsequent synchronization failure can only leave the assets locked.
    if (isWalkthrough && (existingArticle.status === "published" || willBePublished)) {
      await relockWalkthroughMediaForArticle(req.params.id);
    }

    // PATCH historically permits admins to set status. Keep that behavior,
    // but let the transactional publisher own the status transition.
    if (publishingViaPatch) delete validated.status;
    
    let updatedArticle = await storage.updateCmsArticle(req.params.id, validated, getUserId(req));
    if (!updatedArticle) {
      return res.status(500).json({ error: "Failed to update article" });
    }
    if (publishingViaPatch) {
      await publishWalkthroughArticleWithMedia(req.params.id, getUserId(req));
      updatedArticle = await storage.getCmsArticle(req.params.id);
      if (!updatedArticle) throw new Error("Published article could not be reloaded");
    } else if (isWalkthrough && willBePublished) {
      // Synchronize on every PATCH to a published walkthrough, not only on an
      // explicit audience change. This also covers current/future source
      // metadata edits and guarantees stale broad authorization is replaced.
      await unlockWalkthroughMediaForArticle(req.params.id, { requireCompleteSource: true });
    } else if ((updatedArticle as any).origin === "walkthrough" && updatedArticle.status !== "published") {
      await relockWalkthroughMediaBestEffort(req.params.id, "article update");
    }
    await logCmsAction(req, "article", req.params.id, "update", existingArticle, updatedArticle);
    res.json({ data: updatedArticle });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Validation failed", details: error.errors });
    }
    res.status(500).json({ error: "Failed to update article", message: error.message });
  }
});

cmsRouter.delete("/articles/:id", requireAdmin, async (req, res) => {
  try {
    const existingArticle = await storage.getCmsArticle(req.params.id);
    if (!existingArticle) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(existingArticle) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if ((existingArticle as any).origin === "walkthrough") {
      await relockWalkthroughMediaForArticle(req.params.id);
    }
    const deleted = await storage.deleteCmsArticle(req.params.id);
    if (!deleted) {
      return res.status(500).json({ error: "Failed to delete article" });
    }
    await logCmsAction(req, "article", req.params.id, "delete", existingArticle, null);
    res.status(204).send();
  } catch (error: any) {
    res.status(500).json({ error: "Failed to delete article", message: error.message });
  }
});

cmsRouter.post("/articles/:id/publish", requireAdmin, async (req, res) => {
  try {
    const existingArticle = await storage.getCmsArticle(req.params.id);
    if (!existingArticle) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(existingArticle) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if (existingArticle.status === "published") {
      return res.status(409).json({ error: "Article is already published" });
    }
    
    // QApproval: Allow admins to publish directly even if not approved yet
    // But we still update status to published
    const isWalkthrough = (existingArticle as any).origin === "walkthrough";
    let published;
    if (isWalkthrough) {
      await publishWalkthroughArticleWithMedia(req.params.id, getUserId(req));
      published = await storage.getCmsArticle(req.params.id);
    } else {
      published = await storage.publishCmsArticle(req.params.id, getUserId(req));
    }
    if (!published) throw new Error("Failed to publish article");
    await logCmsAction(req, "article", req.params.id, "publish", existingArticle, published);

    const sendNotification = req.body?.sendNotification !== false;
    const scheduledAt = req.body?.scheduledAt; // ISO string
    const deliveryPreference = req.body?.deliveryPreference || "immediate"; // "immediate" | "user_preferences" | "specific_time"

    let notifiedCount = 0;
    if (sendNotification) {
      try {
        // Role-aware scoping (Task #404): a new-article publish is an
        // operational broadcast, so notify Owners + Admins only. Users and
        // Agents no longer receive these.
        const allUsers = await getOperationalRecipients();
        for (const user of allUsers) {
          try {
            // Determine the actual scheduled time based on preference
            let finalScheduledAt = scheduledAt ? new Date(scheduledAt) : null;
            
            if (deliveryPreference === "user_preferences") {
              const prefs = await storage.getUserPreferencesData(String(user.id));
              if (prefs && prefs.quietHoursEnabled) {
                // Logic for quiet hours could be added here
              }
            }

            await storageObj.createNotification({
              userId: String(user.id),
              category: "new_article",
              title: "New Article Published",
              message: `A new article "${(published?.title as any)?.en || published?.title || 'New Article'}" has been published in the Knowledge Base.`,
              icon: "book-open",
              metadata: {
                articleId: published?.id,
                category: published?.category,
                deliveryPreference,
                scheduledAt: finalScheduledAt ? finalScheduledAt.toISOString() : null
              },
              isRead: false,
              dismissedAt: null
            });
            notifiedCount++;
          } catch (err) {
            console.error(`Failed to notify user ${user.id}:`, err);
          }
        }
      } catch (err) {
        console.error("Failed to send publish notifications:", err);
      }
    }

    res.json({ data: published, notifiedCount });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to publish article", message: error.message });
  }
});


cmsRouter.post("/articles/:id/archive", requireAdmin, async (req, res) => {
  try {
    const existingArticle = await storage.getCmsArticle(req.params.id);
    if (!existingArticle) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(existingArticle) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if ((existingArticle as any).origin === "walkthrough") {
      await relockWalkthroughMediaForArticle(req.params.id);
    }
    const archived = await storage.archiveCmsArticle(req.params.id, getUserId(req));
    await relockWalkthroughMediaBestEffort(req.params.id, "archive");
    await logCmsAction(req, "article", req.params.id, "archive", existingArticle, archived);
    res.json({ data: archived });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to archive article", message: error.message });
  }
});

// ======================
// CMS Article Versions Routes
// ======================

cmsRouter.get("/articles/:articleId/versions", requireAuth, async (req, res) => {
  try {
    const article = await storage.getCmsArticle(req.params.articleId);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (!canReadCmsArticle(req, article)) {
      return res.status(403).json({ error: "You are not authorized to view this article" });
    }
    const versions = await storage.getCmsArticleVersions(req.params.articleId);
    res.json({ data: versions, meta: { count: versions.length } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch article versions", message: error.message });
  }
});

cmsRouter.get("/versions/:id", requireAuth, async (req, res) => {
  try {
    const version = await storage.getCmsArticleVersion(req.params.id);
    if (!version) {
      return res.status(404).json({ error: "Version not found" });
    }
    const article = await storage.getCmsArticle(version.articleId);
    if (!article || !canReadCmsArticle(req, article)) {
      return res.status(403).json({ error: "You are not authorized to view this version" });
    }
    res.json({ data: version });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch version", message: error.message });
  }
});

// ======================
// CMS Assets Routes
// ======================

cmsRouter.get("/assets", requireAdmin, async (req, res) => {
  try {
    const { articleId, type, status } = req.query;
    let assets = await storage.getCmsAssets({
      articleId: articleId as string,
      type: type as string,
      status: status as string
    });
    if (getUserRole(req) !== "owner") {
      const visibleAssets = [];
      for (const asset of assets) {
        const article = asset.articleId ? await storage.getCmsArticle(asset.articleId) : null;
        if (!article || !isOwnerOnlyCmsArticle(article)) visibleAssets.push(asset);
      }
      assets = visibleAssets;
    }
    res.json({ data: assets, meta: { count: assets.length } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch assets", message: error.message });
  }
});

cmsRouter.get("/assets/:id", requireAuth, async (req, res) => {
  try {
    const asset = await storage.getCmsAsset(req.params.id);
    if (!asset) {
      return res.status(404).json({ error: "Asset not found" });
    }
    if (asset.articleId) {
      const article = await storage.getCmsArticle(asset.articleId);
      if (article && !canReadCmsArticle(req, article)) {
        return res.status(403).json({ error: "You are not authorized to view this asset" });
      }
    }
    res.json({ data: asset });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch asset", message: error.message });
  }
});

cmsRouter.get("/articles/:articleId/assets", requireAuth, async (req, res) => {
  try {
    const article = await storage.getCmsArticle(req.params.articleId);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if (!canReadCmsArticle(req, article)) {
      return res.status(403).json({ error: "You are not authorized to view this article's assets" });
    }
    const assets = await storage.getCmsAssetsByArticle(req.params.articleId);
    res.json({ data: assets, meta: { count: assets.length } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch article assets", message: error.message });
  }
});

cmsRouter.post("/assets", requireAuth, async (req, res) => {
  try {
    const validated = cmsAssetValidationSchema.parse(req.body);
    if (validated.articleId) {
      const article = await storage.getCmsArticle(validated.articleId);
      if (article && isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
        return res.status(403).json({ error: "BOSS documentation assets are owner-only" });
      }
    }
    const asset = await storage.createCmsAsset(validated, getUserId(req));
    await logCmsAction(req, "asset", asset.id, "create", null, asset);
    res.status(201).json({ data: asset });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Validation failed", details: error.errors });
    }
    res.status(500).json({ error: "Failed to create asset", message: error.message });
  }
});

cmsRouter.patch("/assets/:id", requireAdmin, async (req, res) => {
  try {
    const existingAsset = await storage.getCmsAsset(req.params.id);
    if (!existingAsset) {
      return res.status(404).json({ error: "Asset not found" });
    }
    if (existingAsset.articleId) {
      const article = await storage.getCmsArticle(existingAsset.articleId);
      if (article && isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
        return res.status(403).json({ error: "BOSS documentation assets are owner-only" });
      }
    }
    const validated = cmsAssetValidationSchema.partial().parse(req.body);
    const updatedAsset = await storage.updateCmsAsset(req.params.id, validated);
    await logCmsAction(req, "asset", req.params.id, "update", existingAsset, updatedAsset);
    res.json({ data: updatedAsset });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Validation failed", details: error.errors });
    }
    res.status(500).json({ error: "Failed to update asset", message: error.message });
  }
});

cmsRouter.delete("/assets/:id", requireAdmin, async (req, res) => {
  try {
    const existingAsset = await storage.getCmsAsset(req.params.id);
    if (!existingAsset) {
      return res.status(404).json({ error: "Asset not found" });
    }
    if (existingAsset.articleId) {
      const article = await storage.getCmsArticle(existingAsset.articleId);
      if (article && isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
        return res.status(403).json({ error: "BOSS documentation assets are owner-only" });
      }
    }
    const deleted = await storage.deleteCmsAsset(req.params.id);
    if (!deleted) {
      return res.status(500).json({ error: "Failed to delete asset" });
    }
    await logCmsAction(req, "asset", req.params.id, "delete", existingAsset, null);
    res.status(204).send();
  } catch (error: any) {
    res.status(500).json({ error: "Failed to delete asset", message: error.message });
  }
});

cmsRouter.post("/assets/:id/approve", requireAdmin, async (req, res) => {
  try {
    const existingAsset = await storage.getCmsAsset(req.params.id);
    if (!existingAsset) {
      return res.status(404).json({ error: "Asset not found" });
    }
    if (existingAsset.articleId) {
      const article = await storage.getCmsArticle(existingAsset.articleId);
      if (article && isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
        return res.status(403).json({ error: "BOSS documentation assets are owner-only" });
      }
    }
    if (existingAsset.status === "approved") {
      return res.status(409).json({ error: "Asset is already approved" });
    }
    const approved = await storage.approveCmsAsset(req.params.id, getUserId(req));
    await logCmsAction(req, "asset", req.params.id, "approve", existingAsset, approved);
    res.json({ data: approved });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to approve asset", message: error.message });
  }
});

// ======================
// CMS Workflows Routes
// ======================

cmsRouter.get("/workflows", requireAdmin, async (req, res) => {
  try {
    const { state, assignedTo } = req.query;
    const workflows = await storage.getCmsWorkflows({
      state: state as string,
      assignedTo: assignedTo as string
    });
    res.json({ data: workflows, meta: { count: workflows.length } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch workflows", message: error.message });
  }
});

cmsRouter.get("/workflows/:id", requireAdmin, async (req, res) => {
  try {
    const workflow = await storage.getCmsWorkflow(req.params.id);
    if (!workflow) {
      return res.status(404).json({ error: "Workflow not found" });
    }
    res.json({ data: workflow });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch workflow", message: error.message });
  }
});

cmsRouter.get("/articles/:articleId/workflow", requireAuth, async (req, res) => {
  try {
    const article = await storage.getCmsArticle(req.params.articleId);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if (!canReadCmsArticle(req, article)) {
      return res.status(403).json({ error: "You are not authorized to view this article's workflow" });
    }
    const workflow = await storage.getCmsWorkflowByArticle(req.params.articleId);
    if (!workflow) {
      return res.status(404).json({ error: "Workflow not found for this article" });
    }
    res.json({ data: workflow });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch workflow", message: error.message });
  }
});

cmsRouter.post("/articles/:articleId/submit", requireAuth, async (req, res) => {
  try {
    const { assignedTo, submissionNotes } = req.body;
    const article = await storage.getCmsArticle(req.params.articleId);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if (article.status !== "draft" && article.status !== "rejected") {
      return res.status(409).json({ error: "Only draft or rejected articles can be submitted for review" });
    }
    if ((article as any).origin === "walkthrough") {
      await relockWalkthroughMediaForArticle(req.params.articleId);
    }
    const workflow = await storage.submitCmsArticleForReview(
      req.params.articleId,
      assignedTo,
      submissionNotes
    );
    await relockWalkthroughMediaBestEffort(req.params.articleId, "review submission");
    await logCmsAction(req, "article", req.params.articleId, "submit", article, workflow);
    res.json({ data: workflow });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to submit article for review", message: error.message });
  }
});

cmsRouter.post("/articles/:articleId/approve", requireAdmin, async (req, res) => {
  try {
    const { reviewNotes } = req.body;
    const article = await storage.getCmsArticle(req.params.articleId);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if (article.status !== "in_review") {
      return res.status(409).json({ error: "Only articles in review can be approved" });
    }
    if ((article as any).origin === "walkthrough") {
      await relockWalkthroughMediaForArticle(req.params.articleId);
    }
    const workflow = await storage.approveCmsArticle(
      req.params.articleId,
      getUserId(req),
      reviewNotes
    );
    await relockWalkthroughMediaBestEffort(req.params.articleId, "review approval");
    await logCmsAction(req, "article", req.params.articleId, "approve", article, workflow);
    res.json({ data: workflow });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to approve article", message: error.message });
  }
});

cmsRouter.post("/articles/:articleId/reject", requireAdmin, async (req, res) => {
  try {
    const { reviewNotes } = req.body;
    if (!reviewNotes) {
      return res.status(400).json({ error: "Review notes are required when rejecting an article" });
    }
    const article = await storage.getCmsArticle(req.params.articleId);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (isOwnerOnlyCmsArticle(article) && getUserRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if (article.status !== "in_review") {
      return res.status(409).json({ error: "Only articles in review can be rejected" });
    }
    if ((article as any).origin === "walkthrough") {
      await relockWalkthroughMediaForArticle(req.params.articleId);
    }
    const workflow = await storage.rejectCmsArticle(
      req.params.articleId,
      getUserId(req),
      reviewNotes
    );
    await relockWalkthroughMediaBestEffort(req.params.articleId, "review rejection");
    await logCmsAction(req, "article", req.params.articleId, "reject", article, workflow);
    res.json({ data: workflow });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to reject article", message: error.message });
  }
});

// ======================
// Export to Angular Component
// ======================

cmsRouter.get("/articles/:id/export-angular", requireAuth, async (req, res) => {
  try {
    const article = await storage.getCmsArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }

    if (!canReadCmsArticle(req, article)) {
      return res.status(403).json({ error: "You are not authorized to export this article" });
    }

    let slug = (article as any).slug || article.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!slug || /^\d/.test(slug)) {
      slug = "article-" + slug;
    }
    const componentName = slug
      .split("-")
      .filter((w: string) => w.length > 0)
      .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("");
    const selector = `app-${slug}`;

    const escapedContent = article.content
      .replace(/\\/g, "\\\\")
      .replace(/\$\{/g, "\\${")
      .replace(/`/g, "\\`");

    const escapedTitle = article.title.replace(/'/g, "\\'");
    const escapedSummary = (article.summary || "").replace(/'/g, "\\'");
    const tagsArray = (article.tags || []).map((t: string) => `'${t.replace(/'/g, "\\'")}'`).join(", ");

    const angularComponent = `import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: '${selector}',
  standalone: true,
  imports: [CommonModule],
  template: \`
    <article class="${slug}-article">
      <header>
        <h1>{{ title }}</h1>
        <p class="summary" *ngIf="summary">{{ summary }}</p>
        <div class="meta">
          <span class="category">{{ category }}</span>
          <span class="audience">{{ audienceRole }}</span>
          <span class="status">{{ status }}</span>
        </div>
        <div class="tags" *ngIf="tags.length">
          <span *ngFor="let tag of tags" class="tag">{{ tag }}</span>
        </div>
      </header>
      <section class="content" [innerHTML]="htmlContent"></section>
    </article>
  \`,
  styles: [\`
    :host { display: block; max-width: 800px; margin: 0 auto; padding: 2rem; font-family: system-ui, sans-serif; }
    header { margin-bottom: 2rem; border-bottom: 1px solid #e5e7eb; padding-bottom: 1.5rem; }
    h1 { font-size: 2rem; font-weight: 700; margin: 0 0 0.5rem; color: #111827; }
    .summary { color: #6b7280; font-size: 1.1rem; margin: 0 0 1rem; }
    .meta { display: flex; gap: 0.75rem; flex-wrap: wrap; margin-bottom: 0.75rem; }
    .meta span { font-size: 0.75rem; padding: 0.25rem 0.75rem; border-radius: 9999px; background: #f3f4f6; color: #374151; }
    .tags { display: flex; gap: 0.5rem; flex-wrap: wrap; }
    .tag { font-size: 0.75rem; padding: 0.2rem 0.6rem; border-radius: 4px; background: #dbeafe; color: #1e40af; }
    .content { line-height: 1.7; color: #374151; }
    ::ng-deep .content h2 { font-size: 1.5rem; font-weight: 600; margin: 1.5rem 0 0.75rem; }
    ::ng-deep .content h3 { font-size: 1.25rem; font-weight: 600; margin: 1.25rem 0 0.5rem; }
    ::ng-deep .content p { margin: 0 0 1rem; }
    ::ng-deep .content ul, ::ng-deep .content ol { padding-left: 1.5rem; margin: 0 0 1rem; }
    ::ng-deep .content code { background: #f3f4f6; padding: 0.15rem 0.4rem; border-radius: 4px; font-size: 0.9em; }
    ::ng-deep .content pre { background: #1f2937; color: #e5e7eb; padding: 1rem; border-radius: 8px; overflow-x: auto; margin: 0 0 1rem; }
    ::ng-deep .content blockquote { border-left: 4px solid #3b82f6; padding-left: 1rem; margin: 0 0 1rem; color: #6b7280; }
    ::ng-deep .content img { max-width: 100%; border-radius: 8px; }
    ::ng-deep .content a { color: #2563eb; text-decoration: underline; }
  \`]
})
export class ${componentName}Component {
  title = '${escapedTitle}';
  summary = '${escapedSummary}';
  category = '${article.category}';
  audienceRole = '${article.audienceRole}';
  status = '${article.status}';
  tags: string[] = [${tagsArray}];
  htmlContent = \`${escapedContent}\`;
}
`;

    const filename = `${slug}.component.ts`;
    res.setHeader("Content-Type", "application/typescript");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    await logCmsAction(req, "article", req.params.id, "export_angular", null, { format: "angular-component", filename });
    res.send(angularComponent);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to export Angular component", message: error.message });
  }
});

// ======================
// CMS Audit Log Routes
// ======================

cmsRouter.get("/audit-logs", requireAdmin, async (req, res) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
    const logs = await storage.getCmsAuditLogs(limit);
    res.json({ data: logs, meta: { count: logs.length } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch audit logs", message: error.message });
  }
});

cmsRouter.get("/audit-logs/:entityType/:entityId", requireAdmin, async (req, res) => {
  try {
    const { entityType, entityId } = req.params;
    const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;
    const logs = await storage.getCmsAuditLogsByEntity(entityType, entityId, limit);
    res.json({ data: logs, meta: { count: logs.length, entityType, entityId } });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch audit logs", message: error.message });
  }
});
