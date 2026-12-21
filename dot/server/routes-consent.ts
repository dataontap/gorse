// Task #547: Consented data monetization & value exchange routes.
//
//   Subscriber (requireAuth, own data only):
//     GET  /api/consent/me                      → consent registry + history
//     POST /api/consent/me/:category            → { action: "grant"|"revoke" }
//     GET  /api/consent/me/offers               → eligible offers + my responses
//     POST /api/consent/me/offers/:id/respond   → { response }
//
//   Staff (requireStaff + org scope) — the diagnostics value exchange:
//     GET  /api/consent/users/:id/diagnostics   → { shared: false } unless the
//          target user has granted the network_diagnostics category. NO CPNI
//          identifiers are ever included here (CPNI gating is unchanged).
//
//   Admin (requireAdmin):
//     GET/POST           /api/consent/admin/offers
//     PUT/DELETE         /api/consent/admin/offers/:id
//     GET                /api/consent/admin/analytics?brandId=
import { Router, type Request } from "express";
import { z } from "zod";
import { requireAuth, requireStaff, requireAdmin, getEffectiveRole } from "./middleware/auth";
import { logUserActivity } from "./middleware/activity-logger";
import {
  CONSENT_CATEGORIES,
  isConsentCategory,
  DIAGNOSTICS_CONSENT_CATEGORY,
  OFFER_CATEGORIES,
} from "@shared/consent-categories";
import {
  getConsentsForUser,
  getConsentEventsForUser,
  setConsent,
  hasActiveConsent,
  listEligibleOffersForUser,
  recordOfferResponse,
  getOffer,
  listOffers,
  createOffer,
  updateOffer,
  deleteOffer,
  getConsentAnalytics,
  getDiagnosticsSummary,
} from "./storage-consent";
import { staffScopeAllows } from "./user360-scope";
import * as storage from "./storage";
import type { User } from "@shared/schema";

export const consentRouter = Router();

// ---------------------------------------------------------------------------
// Subscriber self-service
// ---------------------------------------------------------------------------

consentRouter.get("/me", requireAuth, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const [consents, history] = await Promise.all([
      getConsentsForUser(actor.id),
      getConsentEventsForUser(actor.id),
    ]);
    const byCat = new Map(consents.map((c) => [c.category, c]));
    res.json({
      categories: CONSENT_CATEGORIES.map((def) => {
        const c = byCat.get(def.id);
        return {
          category: def.id,
          status: c?.status ?? "revoked",
          grantedAt: c?.grantedAt ?? null,
          revokedAt: c?.revokedAt ?? null,
          purposeText: c?.purposeText ?? null,
        };
      }),
      history,
    });
  } catch (e) {
    console.error("[consent] fetch failed:", e);
    res.status(500).json({ message: "Failed to load consent settings" });
  }
});

const consentActionSchema = z.object({
  action: z.enum(["grant", "revoke"]),
  purposeText: z.string().max(2000).optional(),
});

consentRouter.post("/me/:category", requireAuth, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const category = req.params.category;
    if (!isConsentCategory(category)) {
      return res.status(400).json({ message: "Unknown consent category" });
    }
    const parsed = consentActionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid request body" });
    const { action, purposeText } = parsed.data;
    const def = CONSENT_CATEGORIES.find((c) => c.id === category)!;
    await setConsent({
      userId: actor.id,
      category,
      action: action === "grant" ? "granted" : "revoked",
      // Keep the exact value statement shown at grant time for the audit trail.
      purposeText: action === "grant" ? (purposeText || `${def.shares} In return: ${def.value}`) : null,
      actorUserId: actor.id,
    });
    await logUserActivity(
      actor.id,
      action === "grant" ? "consent_granted" : "consent_revoked",
      "privacy",
      `${action === "grant" ? "Granted" : "Revoked"} data-sharing consent: ${category}`,
      req,
      "data_consent",
      category,
      { category, action }
    );
    res.json({ success: true, category, status: action === "grant" ? "granted" : "revoked" });
  } catch (e) {
    console.error("[consent] update failed:", e);
    res.status(500).json({ message: "Failed to update consent" });
  }
});

consentRouter.get("/me/offers", requireAuth, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const offers = await listEligibleOffersForUser(actor.id);
    res.json({ offers });
  } catch (e) {
    console.error("[consent] offers fetch failed:", e);
    res.status(500).json({ message: "Failed to load offers" });
  }
});

const respondSchema = z.object({ response: z.enum(["interested", "accepted", "dismissed"]) });

consentRouter.post("/me/offers/:id/respond", requireAuth, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const parsed = respondSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid response" });
    // Only allow responding to offers the user is actually eligible for.
    const eligible = await listEligibleOffersForUser(actor.id);
    const offer = eligible.find((o) => o.id === req.params.id);
    if (!offer) return res.status(404).json({ message: "Offer not found or not available to you" });
    await recordOfferResponse({ offerId: offer.id, userId: actor.id, response: parsed.data.response });
    await logUserActivity(
      actor.id,
      `offer_${parsed.data.response}`,
      "offers",
      `${parsed.data.response === "accepted" ? "Accepted" : parsed.data.response === "interested" ? "Expressed interest in" : "Dismissed"} offer "${offer.title}"`,
      req,
      "value_offer",
      offer.id,
      { offerId: offer.id, response: parsed.data.response }
    );
    res.json({ success: true, offerId: offer.id, response: parsed.data.response });
  } catch (e) {
    console.error("[consent] offer response failed:", e);
    res.status(500).json({ message: "Failed to record response" });
  }
});

// ---------------------------------------------------------------------------
// Staff: diagnostics value exchange (consent-gated, no CPNI identifiers)
// ---------------------------------------------------------------------------

consentRouter.get("/users/:id/diagnostics", requireStaff, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const targetId = req.params.id;
    const target = await storage.getUser(targetId);
    if (!target) return res.status(404).json({ message: "User not found" });
    const role = getEffectiveRole(req) ?? "";
    if (!staffScopeAllows(role, (actor as any).organizationId ?? null, (target as any).organizationId ?? null)) {
      return res.status(403).json({ message: "Subscriber is outside your organization scope" });
    }
    const shared = await hasActiveConsent(targetId, DIAGNOSTICS_CONSENT_CATEGORY);
    if (!shared) {
      return res.json({ shared: false, category: DIAGNOSTICS_CONSENT_CATEGORY });
    }
    const diagnostics = await getDiagnosticsSummary(targetId);
    res.json({ shared: true, category: DIAGNOSTICS_CONSENT_CATEGORY, diagnostics });
  } catch (e) {
    console.error("[consent] diagnostics fetch failed:", e);
    res.status(500).json({ message: "Failed to load diagnostics" });
  }
});

// ---------------------------------------------------------------------------
// Admin: offers catalog CRUD + analytics
// ---------------------------------------------------------------------------

const offerSchema = z.object({
  brandId: z.string().nullable().optional(),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(4000),
  category: z.enum(OFFER_CATEGORIES),
  requiredConsentCategory: z
    .string()
    .nullable()
    .optional()
    .refine((v) => v == null || v === "" || isConsentCategory(v), "Unknown consent category"),
  eligiblePlanIds: z.array(z.string()).max(200).optional(),
  status: z.enum(["active", "paused", "archived"]).optional(),
});

consentRouter.get("/admin/offers", requireAdmin, async (req: Request, res) => {
  try {
    const brandId = typeof req.query.brandId === "string" && req.query.brandId ? req.query.brandId : null;
    const offers = await listOffers({ brandId, includeArchived: true });
    res.json({ offers });
  } catch (e) {
    console.error("[consent] admin offers fetch failed:", e);
    res.status(500).json({ message: "Failed to load offers" });
  }
});

consentRouter.post("/admin/offers", requireAdmin, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const parsed = offerSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.errors[0]?.message ?? "Invalid offer" });
    const d = parsed.data;
    const offer = await createOffer({
      brandId: d.brandId || null,
      title: d.title,
      description: d.description,
      category: d.category,
      requiredConsentCategory: d.requiredConsentCategory || null,
      eligiblePlanIds: d.eligiblePlanIds ?? [],
      status: d.status ?? "active",
      createdBy: actor.id,
    });
    await logUserActivity(actor.id, "offer_created", "offers", `Created offer "${offer.title}"`, req, "value_offer", offer.id, { offerId: offer.id });
    res.status(201).json({ offer });
  } catch (e) {
    console.error("[consent] offer create failed:", e);
    res.status(500).json({ message: "Failed to create offer" });
  }
});

consentRouter.put("/admin/offers/:id", requireAdmin, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const parsed = offerSchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.errors[0]?.message ?? "Invalid offer" });
    const d = parsed.data;
    const offer = await updateOffer(req.params.id, {
      ...(d.brandId !== undefined ? { brandId: d.brandId || null } : {}),
      ...(d.title !== undefined ? { title: d.title } : {}),
      ...(d.description !== undefined ? { description: d.description } : {}),
      ...(d.category !== undefined ? { category: d.category } : {}),
      ...(d.requiredConsentCategory !== undefined ? { requiredConsentCategory: d.requiredConsentCategory || null } : {}),
      ...(d.eligiblePlanIds !== undefined ? { eligiblePlanIds: d.eligiblePlanIds } : {}),
      ...(d.status !== undefined ? { status: d.status } : {}),
    });
    if (!offer) return res.status(404).json({ message: "Offer not found" });
    await logUserActivity(actor.id, "offer_updated", "offers", `Updated offer "${offer.title}"`, req, "value_offer", offer.id, { offerId: offer.id });
    res.json({ offer });
  } catch (e) {
    console.error("[consent] offer update failed:", e);
    res.status(500).json({ message: "Failed to update offer" });
  }
});

consentRouter.delete("/admin/offers/:id", requireAdmin, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const offer = await getOffer(req.params.id);
    if (!offer) return res.status(404).json({ message: "Offer not found" });
    await deleteOffer(offer.id);
    await logUserActivity(actor.id, "offer_deleted", "offers", `Deleted offer "${offer.title}"`, req, "value_offer", offer.id, { offerId: offer.id });
    res.json({ success: true });
  } catch (e) {
    console.error("[consent] offer delete failed:", e);
    res.status(500).json({ message: "Failed to delete offer" });
  }
});

consentRouter.get("/admin/analytics", requireAdmin, async (req: Request, res) => {
  try {
    const brandId = typeof req.query.brandId === "string" && req.query.brandId ? req.query.brandId : null;
    const analytics = await getConsentAnalytics(brandId);
    res.json(analytics);
  } catch (e) {
    console.error("[consent] analytics failed:", e);
    res.status(500).json({ message: "Failed to load analytics" });
  }
});
