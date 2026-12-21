import type { Express } from "express";
import { logUserActivity } from "./middleware/activity-logger";
import type { User } from "@shared/schema";
import { isRecoveryMode } from "./recovery-mode";
import { registerClerkAuthRoutes } from "./clerk-auth";
import { sanitizeReturnTo } from "./return-to";

// Browser authentication is handled by Replit-managed Clerk (see
// server/clerk-auth.ts). The legacy Google OAuth, email+password and
// password-management endpoints no longer issue sessions; they answer 410 so
// stale clients and bookmarks get an explicit, non-silent failure.
const RETIRED_AUTH_ENDPOINTS: Array<{ method: "get" | "post"; path: string }> = [
  { method: "get", path: "/api/auth/google" },
  { method: "get", path: "/api/auth/google/callback" },
  { method: "post", path: "/api/auth/login" },
  { method: "post", path: "/api/auth/set-password" },
];

export function registerAuthRoutes(app: Express) {
  // /api/auth/user, /api/auth/link, /api/auth/logout
  registerClerkAuthRoutes(app);

  for (const { method, path } of RETIRED_AUTH_ENDPOINTS) {
    app[method](path, (req, res) => {
      res.set("Cache-Control", "no-store");
      if (method === "get") {
        // Bookmarked "/api/auth/google?returnTo=…" links keep their (safe)
        // destination; anything else is dropped so this can never redirect
        // off-site.
        const returnTo = sanitizeReturnTo(req.query.returnTo);
        return res.redirect(
          302,
          `/sign-in?error=legacy_login_retired${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ""}`,
        );
      }
      return res.status(410).json({
        code: "legacy_login_retired",
        message: "Password and Google sign-in have moved. Sign in at /sign-in.",
      });
    });
  }

  // ---- Temporary "View as" role override (Task #128) ----------------------
  // Admin/Owner only. Lets the user preview the platform as another lower-
  // privilege role, including the distinct User-equivalent Tester role,
  // without changing their DB role. Override is per-session and cleared on
  // logout. It can never elevate, and only callers whose REAL role is admin
  // or owner may set it. The app-context session that stores it is bound to
  // the verified Clerk identity (see clerkIdentityBridge).

  app.post("/api/auth/role-view", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ message: "Authentication required" });
    }
    const realUser = req.user as User;
    const realRole = realUser.role;
    if (realRole !== "admin" && realRole !== "owner") {
      return res
        .status(403)
        .json({ message: "Only Admins and Owners can use role view." });
    }
    const requested = req.body?.role;
    if (
      requested !== "agent" &&
      requested !== "user" &&
      requested !== "tester" &&
      requested !== "partner" &&
      requested !== "curp" &&
      requested !== "admin"
    ) {
      return res
        .status(400)
        .json({ message: "Role view can only be set to 'agent', 'partner', 'curp', 'user', 'tester', or 'admin'." });
    }
    // Downgrade-only, never elevate. The `admin` preview is an Owner→Admin
    // step-down and must be rejected for every other real role. This route
    // check is the source of truth; the middleware clamp is defense-in-depth.
    if (requested === "admin" && realRole !== "owner") {
      return res
        .status(403)
        .json({ message: "Only Owners can preview as Admin." });
    }
    req.session.viewAsRole = requested;
    req.session.save(async (saveErr) => {
      if (saveErr) {
        console.error("[Auth] Failed to save viewAsRole on session:", saveErr);
        return res.status(500).json({ message: "Failed to set role view" });
      }
      if (!isRecoveryMode()) {
        try {
          await logUserActivity(
            realUser.id,
            "role_view_set",
            "auth",
            `Started previewing as ${requested}`,
            req,
            "session",
            null,
            { realRole, viewAsRole: requested }
          );
        } catch (logErr) {
          console.error("[Auth] Failed to log role-view set:", logErr);
        }
      }
      res.json({ viewAsRole: requested, realRole, role: requested });
    });
  });

  app.delete("/api/auth/role-view", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ message: "Authentication required" });
    }
    const realUser = req.user as User;
    // Symmetric with POST: only Admin/Owner real roles can clear a role-view
    // override. Regular users never have one set, so this also protects
    // against accidental no-op calls from non-staff sessions.
    if (realUser.role !== "admin" && realUser.role !== "owner") {
      return res
        .status(403)
        .json({ message: "Only Admins and Owners can use role view." });
    }
    const previous = req.session.viewAsRole;
    delete req.session.portalPreviewBrand;
    delete req.session.viewAsRole;
    req.session.save(async (saveErr) => {
      if (saveErr) {
        console.error("[Auth] Failed to clear viewAsRole on session:", saveErr);
        return res.status(500).json({ message: "Failed to exit role view" });
      }
      if (
        !isRecoveryMode() &&
        (
          previous === "agent" ||
          previous === "user" ||
          previous === "tester" ||
          previous === "partner" ||
          previous === "curp" ||
          previous === "admin"
        )
      ) {
        try {
          await logUserActivity(
            realUser.id,
            "role_view_cleared",
            "auth",
            `Exited role view (was ${previous})`,
            req,
            "session",
            null,
            { realRole: realUser.role, previousViewAsRole: previous }
          );
        } catch (logErr) {
          console.error("[Auth] Failed to log role-view clear:", logErr);
        }
      }
      res.json({ viewAsRole: null, realRole: realUser.role, role: realUser.role });
    });
  });
}
