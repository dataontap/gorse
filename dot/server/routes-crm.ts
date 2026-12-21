import { Router } from "express";
import { requireAdmin, requireStaff, getEffectiveRole } from "./middleware/auth";
import * as storage from "./storage";
import { storage as storageObj } from "./storage";
import { notifyUser } from "./notification-targeting";
import { resolveCrmRoleScopeUpdate } from "./crm-role-scope";
import type { User } from "@shared/schema";
import {
  insertUserProfileSchema,
  insertUserAddressSchema,
  insertUserPreferencesSchema,
  insertSupportTicketSchema,
  updateSupportTicketSchema,
  insertTicketCommentSchema,
  insertUserSubscriptionSchema,
  insertUsageRecordSchema,
  insertPaymentSchema,
  insertPaymentMethodSchema,
  insertInvoiceSchema,
  insertGroupSchema,
} from "@shared/schema";
import { z } from "zod";
import { supportKpiQuerySchema } from "@shared/support-kpis";
import { getSupportKpis, getSupportKpiScopes, SupportKpiError } from "./support-kpis";

export const crmRouter = Router();
import { activationOptions, activateStaff } from "./staff-activation";

// Staff (incl. agents) may read the lightweight ticket-stats rollup used by
// the WNOC Support KPIs tab (Task #606); everything else stays admin/owner.
crmRouter.use((req, res, next) => {
  if (req.method === "GET" && req.path === "/tickets/stats") {
    return requireStaff(req, res, next);
  }
  return requireAdmin(req, res, next);
});

// Task #864: Owner/Admin-only, aggregate-only support reporting. These routes
// deliberately remain inside the CRM admin gate above; unlike migration routes
// they project neither member data nor migration metadata.
crmRouter.get("/support-kpis/scopes", async (_req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    res.json(await getSupportKpiScopes());
  } catch (error: any) {
    res.status(error instanceof SupportKpiError ? error.status : 500).json({
      message: error instanceof SupportKpiError ? error.message : "Unable to load support KPI scopes",
      code: error instanceof SupportKpiError ? error.code : "SUPPORT_KPI_UNAVAILABLE",
    });
  }
});

crmRouter.get("/support-kpis", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    const input = supportKpiQuerySchema.parse(req.query);
    res.json(await getSupportKpis(input));
  } catch (error: any) {
    const status = error instanceof SupportKpiError ? error.status : error?.name === "ZodError" ? 400 : 500;
    res.status(status).json({
      message: error instanceof SupportKpiError ? error.message : status === 400 ? "Invalid support KPI query" : "Unable to load support KPIs",
      code: error instanceof SupportKpiError ? error.code : status === 400 ? "SUPPORT_KPI_QUERY_INVALID" : "SUPPORT_KPI_UNAVAILABLE",
    });
  }
});

crmRouter.get("/users", async (_req, res) => {
  try {
    const { wasRecovered } = await import("./oxio-provisioning");
    const usersList = await storage.getAllUsers();
    // Task #655: env-gate the denormalized line fields in the list payload so
    // archived/stale-environment credentials never surface in the CRM grid.
    const { getEnvSafeUserLineFieldsMap } = await import("./oxio-line-fields");
    const safeMap = await getEnvSafeUserLineFieldsMap(usersList as any[]);
    const decorated = (usersList as any[]).map((u: any) => {
      const safe = u.oxioLineId ? safeMap.get(u.oxioLineId) : null;
      return {
        ...u,
        oxioLineId: safe?.lineId ?? null,
        oxioPhoneNumber: safe?.phoneNumber ?? null,
        oxioIccid: safe?.iccid ?? null,
        oxioActivationUrl: safe?.activationUrl ?? null,
        oxioActivationCode: safe?.activationCode ?? null,
        oxioQrCodeUrl: safe?.qrCodeUrl ?? null,
        oxioLineStatus: safe?.status ?? null,
        oxioLineCountry: safe?.countryCode ?? null,
        oxioRecovered: wasRecovered(u.id),
      };
    });
    res.json(decorated);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Staff-assisted activation uses the shared orchestration service; these routes
// intentionally contain no carrier, payment, or subscription business logic.
crmRouter.get("/users/:userId/activation-options", async (req, res) => {
  try { res.json(await activationOptions(req.params.userId, req.user, "admin_crm")); }
  catch (e: any) { res.status(e.statusCode || 500).json({ message: e.message }); }
});
crmRouter.get("/users/:userId/activation-area-codes", async (req, res) => {
  try {
    const { suggestNearestAreaCodes } = await import("./oxio-line-provisioning");
    res.json(await suggestNearestAreaCodes(req));
  } catch (e: any) {
    res.status(e.statusCode || 500).json({ message: e.message });
  }
});
crmRouter.post("/users/:userId/activate", async (req, res) => {
  try {
    const result = await activateStaff(req, req.params.userId, "admin_crm");
    res.status(result.status === "pending" ? 202 : 201).json(result);
  }
  catch (e: any) { res.status(e.statusCode || 400).json({ message: e.message, status: e.status || "failed" }); }
});

crmRouter.get("/users/:userId", async (req, res) => {
  try {
    const user = await storage.getUser(req.params.userId);
    if (!user) return res.status(404).json({ message: "User not found" });
    const profile = await storage.getUserProfile(req.params.userId);
    const addresses = await storage.getUserAddresses(req.params.userId);
    const preferences = await storage.getUserPreferencesData(req.params.userId);
    const tickets = await storage.getUserSupportTickets(req.params.userId);
    const logs = await storage.getUserLogs(req.params.userId);
    const apiLogs = await storage.getUserApiCallLogs(req.params.userId);
    // Dot eSIM line details — sourced from the oxio_lines table (the same
    // source of truth the admin Line Management page shows) so the profile and
    // Line Management never disagree. Enriched with a generated LPA QR data URL.
    let oxioLine: any = null;
    try {
      const allLines = await storage.getOxioLines({ userId: req.params.userId });
      // Task #655: never surface archived or other-environment lines as the
      // active line — those are history, not live credentials.
      const { getOxioConfig } = await import("./oxio-client");
      const crmEnv = getOxioConfig().environment;
      const lines = (allLines as any[]).filter(
        // Only explicitly current-environment, non-archived rows qualify;
        // legacy NULL-env rows are stale by policy.
        (l: any) => !l.archivedAt && l.oxioEnvironment === crmEnv,
      );
      if (lines.length) {
        const primary =
          (user.oxioLineId && lines.find((l: any) => l.lineId === user.oxioLineId)) ||
          lines.find((l: any) => ["ACTIVATED", "ACTIVE"].includes((l.status || "").toUpperCase())) ||
          lines[0];
        const { generateLpaQrDataUrl } = await import("./oxio-client");
        // Task #728: a flagged SIM credential fault (stale post-swap
        // activation code) blanks the installable credentials — the code is
        // known-dead. Fault presence read from sim_fault_reason (text)
        // because neon-http parses timestamp columns as null.
        const faulted = !!(primary as any).simFaultReason;
        const qrCodeDataUrl = faulted
          ? null
          : await generateLpaQrDataUrl(primary.activationUrl || primary.activationCode || null);
        oxioLine = {
          ...primary,
          ...(faulted ? { activationUrl: null, activationCode: null, qrCodeUrl: null } : {}),
          simCredentialFault: faulted,
          qrCodeDataUrl,
        };
      }
      // Task #717: opening a user whose line is missing its phone number (or
      // whose data is stale) kicks a background refresh from Dot so the next
      // load shows fresh details. Fire-and-forget; never blocks the response.
      const { maybeBackgroundRefreshUserLines } = await import("./oxio-line-refresh");
      maybeBackgroundRefreshUserLines({
        id: user.id,
        oxioEndUserId: (user as any).oxioEndUserId,
        phoneNumber: oxioLine?.phoneNumber ?? null,
        updatedAt: oxioLine?.updatedAt ?? null,
      });
    } catch (lineErr) {
      console.error("Error loading Dot line for user profile:", lineErr);
    }
    res.json({ user, profile, addresses, preferences, tickets, logs, apiLogs, oxioLine });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.put("/users/:userId", async (req, res) => {
  try {
    const actor = req.user as User;
    const managedAccount = await storage.getUser(req.params.userId);
    if (managedAccount?.role === "brandadmin" && getEffectiveRole(req) !== "owner") {
      return res.status(403).json({message:"Only an unrestricted Owner may change a BrandAdmin account"});
    }
    const updateSchema = z.object({
      name: z.string().optional(),
      email: z.string().email().optional(),
      role: z.enum(["user", "tester", "admin", "owner", "agent"]).optional(),
      organizationId: z.string().min(1).nullable().optional(),
      // Admins/Owners can set or clear a member's Dot end-user ID. Empty
      // string / null clears it; a value links the user to that Dot record.
      oxioEndUserId: z.string().trim().nullable().optional(),
      enabled: z.boolean().optional(),
    });
    const data = updateSchema.parse(req.body);
    let resolvedOrganizationId: string | null | undefined;
    let shouldWriteOrganization = false;

    if (data.role || Object.prototype.hasOwnProperty.call(data, "organizationId")) {
      const target = await storage.getUser(req.params.userId);
      if (!target) return res.status(404).json({ message: "User not found" });
      const isOwnerActor = actor.role === "owner";
      // Only Owners can grant Owner, or modify another Owner's role. Admins may grant Admin or Agent.
      if (data.role === "owner" && !isOwnerActor) {
        return res.status(403).json({ message: "Only owners can grant the owner role" });
      }
      if (target.role === "owner" && !isOwnerActor) {
        return res.status(403).json({ message: "Only owners can change another owner's role" });
      }
      // Don't allow demoting the last Owner
      if (target.role === "owner" && data.role !== "owner") {
        const allUsers = await storage.getAllUsers();
        const remainingOwners = allUsers.filter(
          (u: any) => u.id !== target.id && u.role === "owner"
        );
        if (remainingOwners.length === 0) {
          return res.status(400).json({
            message: "Cannot demote the last Owner. Promote another user to Owner first.",
          });
        }
      }
      const roleScope = resolveCrmRoleScopeUpdate({
        currentRole: target.role,
        currentOrganizationId: target.organizationId,
        requestedRole: data.role,
        organizationProvided: Object.prototype.hasOwnProperty.call(
          data,
          "organizationId",
        ),
        requestedOrganizationId: data.organizationId,
      });
      if (roleScope.error) {
        return res.status(400).json({ message: roleScope.error });
      }
      resolvedOrganizationId = roleScope.organizationId;
      shouldWriteOrganization = roleScope.shouldWriteOrganization;
      if (roleScope.effectiveRole === "agent") {
        const organization = await storage.getOrganization(
          roleScope.organizationId!,
        );
        if (!organization) return res.status(400).json({ message: "Organization not found" });
      }
    }

    // Translate an Dot end-user ID change into the full set of sync columns so
    // the admin grid reflects the new link immediately. Setting a value marks
    // the user "linked"; clearing it resets the status to "pending".
    const updatePayload: Record<string, any> = { ...data };
    if (shouldWriteOrganization) {
      updatePayload.organizationId = resolvedOrganizationId;
    }
    if (Object.prototype.hasOwnProperty.call(data, "oxioEndUserId")) {
      const raw = (data.oxioEndUserId ?? "").toString().trim();
      if (raw) {
        updatePayload.oxioEndUserId = raw;
        updatePayload.oxioSyncStatus = "linked";
        updatePayload.oxioLastSyncAt = new Date();
        updatePayload.oxioLastError = null;
        const { getOxioConfig } = await import("./oxio-client");
        updatePayload.oxioLastSyncEnv = getOxioConfig().baseUrl;
      } else {
        updatePayload.oxioEndUserId = null;
        updatePayload.oxioSyncStatus = "pending";
        updatePayload.oxioLastError = null;
      }
    }

    const updated = await storage.updateUser(req.params.userId, updatePayload);
    if (!updated) return res.status(404).json({ message: "User not found" });
    if (data.role) {
      // Account notification (Task #404): the affected user is told about their
      // own role change, regardless of who made it.
      await notifyUser(req.params.userId, {
        category: "account_profile",
        title: "Your role changed",
        message: `Your account role is now ${data.role}.`,
        icon: "ShieldCheck",
        metadata: { redirectUrl: "/me/settings" },
      });
    }
    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// NOTE: The CRM "Add user / Add contact" flow reuses the existing
// `POST /api/admin/invites` endpoint defined in `server/routes.ts` instead
// of duplicating invite-issuance logic here. Per Task #122, pending invites
// are also fetched directly from `GET /api/admin/invites?status=pending`
// and the retract action uses `PATCH /api/admin/invites/:id/retract`.

// Create a team member directly. There is no password any more: the member
// signs in through the managed identity provider with this exact email and
// claims the pre-created account on first verified sign-in via the explicit
// sign-in cohort (server/clerk-auth.ts). Role rules mirror the invite/update
// paths: only Owners can grant Owner. A legacy `password` field is ignored
// (never stored) so older CRM clients fail loudly in the UI, not silently
// here — the response says so.
crmRouter.post("/users", async (req, res) => {
  try {
    const actor = req.user as User;
    const createSchema = z.object({
      name: z.string().trim().min(1, "Name is required"),
      email: z.string().email("A valid email is required"),
      role: z.enum(["user", "tester", "admin", "owner", "agent"]),
      password: z.string().optional(),
      oxioEndUserId: z.string().trim().optional(),
    });
    const data = createSchema.parse(req.body);

    if (data.role === "owner" && actor.role !== "owner") {
      return res.status(403).json({ message: "Only owners can grant the owner role" });
    }

    const emailLower = data.email.toLowerCase().trim();
    const existing = await storage.getUserByEmail(emailLower);
    if (existing) {
      return res.status(409).json({ message: "A user with this email already exists" });
    }

    const oxioId = data.oxioEndUserId?.trim() || null;

    const created = await storage.createUser({
      email: emailLower,
      name: data.name,
      role: data.role,
      mustChangePassword: false,
      ...(oxioId
        ? {
            oxioEndUserId: oxioId,
            oxioSyncStatus: "linked",
            oxioLastSyncAt: new Date(),
            oxioLastSyncEnv: (await import("./oxio-client")).getOxioConfig().baseUrl,
          }
        : {}),
    } as any);

    const sanitized =
      (created?.id ? await storage.getUser(created.id) : null) ??
      (await storage.getUserByEmail(emailLower));
    if (!sanitized) {
      return res.status(500).json({ message: "User created but could not be loaded." });
    }

    // Enrol the new account so the invited person can claim it on first
    // verified sign-in (exact email match, this environment only).
    try {
      const { enrolSigninCohort, clerkIssuer } = await import("./clerk-auth");
      await enrolSigninCohort({ issuer: clerkIssuer(), userId: sanitized.id, email: emailLower, enrolledBy: `user:${actor.id}` });
    } catch (cohortErr) {
      console.error("[crm] sign-in cohort enrolment failed:", (cohortErr as Error)?.message || cohortErr);
      return res.status(201).json({ ...sanitized, signInEnrolled: false, signInNotice: "Account created, but first sign-in enrolment failed. Re-run enrolment from the identity tools." });
    }
    res.status(201).json({
      ...sanitized,
      signInEnrolled: true,
      ...(typeof data.password === "string"
        ? { signInNotice: "Passwords are no longer used. The member signs in with their email through the managed identity provider." }
        : {}),
    });
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// Password administration is retired: recovery is handled by the managed
// identity provider's own first-login / account-recovery flows. Keep the route
// so old clients get an explicit answer instead of a silent 404.
crmRouter.post("/users/:userId/password", async (_req, res) => {
  res.status(410).json({
    code: "legacy_login_retired",
    message: "Passwords are no longer managed here. Members sign in and recover access through the identity provider.",
  });
});

// Sign-in access tools (the replacement for password administration). The
// BrandAdmin subject protection in brandWorkspaceBoundary already restricts
// every write under /api/crm/users/:id/* for protected subjects to an
// unrestricted Owner; the Owner-target rule below mirrors the legacy password
// reset rule ("only Owners may act on another Owner").
async function signinTargetAllowed(req: any, res: any) {
  const actor = req.user as User;
  const target = await storage.getUser(req.params.userId);
  if (!target) {
    res.status(404).json({ message: "User not found" });
    return null;
  }
  if ((target.role === "owner" && actor.role !== "owner") ||
      (target.role === "brandadmin" && getEffectiveRole(req) !== "owner")) {
    res.status(403).json({ message: "Only owners can manage another owner's sign-in access" });
    return null;
  }
  return target;
}

crmRouter.get("/users/:userId/signin", async (req, res) => {
  try {
    const target = await storage.getUser(req.params.userId);
    if (!target) return res.status(404).json({ message: "User not found" });
    const { getSigninAccessStatus, clerkIssuer } = await import("./clerk-auth");
    res.set("Cache-Control", "private, no-store");
    res.json(await getSigninAccessStatus(clerkIssuer(), target.id));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// (Re-)enrol the member so the person who verifies exactly this email at the
// identity provider can claim the account on first sign-in. Never grants
// access by itself: the identity provider still verifies the address, and a
// disabled account stays denied.
crmRouter.post("/users/:userId/signin/enrol", async (req, res) => {
  try {
    const actor = req.user as User;
    const target = await signinTargetAllowed(req, res);
    if (!target) return;
    if (target.enabled === false) {
      return res.status(409).json({ message: "Enable the account before enrolling it for sign-in." });
    }
    const { enrolSigninCohort, getSigninAccessStatus, clerkIssuer } = await import("./clerk-auth");
    const issuer = clerkIssuer();
    const status = await getSigninAccessStatus(issuer, target.id);
    if (status.linked) {
      return res.status(409).json({ message: "This account already has an active sign-in identity. Revoke it first to let the member re-link." });
    }
    const outcome = await enrolSigninCohort({ issuer, userId: target.id, email: target.email, enrolledBy: `user:${actor.id}` });
    res.json({ outcome, status: await getSigninAccessStatus(issuer, target.id) });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Revoke the member's active sign-in identity (history is kept). Owner only:
// this is the sanctioned "relink" path when a person lost or changed their
// identity-provider account. Optional `reenrol` re-opens first-sign-in
// claiming for the same email.
crmRouter.post("/users/:userId/signin/revoke", async (req, res) => {
  try {
    const actor = req.user as User;
    if (actor.role !== "owner" || getEffectiveRole(req) !== "owner") {
      return res.status(403).json({ message: "Only an Owner can revoke a member's sign-in identity" });
    }
    const target = await signinTargetAllowed(req, res);
    if (!target) return;
    if (target.id === actor.id) {
      return res.status(400).json({ message: "You cannot revoke your own sign-in identity from here." });
    }
    const body = z.object({ reason: z.string().trim().min(3).max(300), reenrol: z.boolean().optional() }).parse(req.body ?? {});
    const { revokeSigninAccess, getSigninAccessStatus, clerkIssuer } = await import("./clerk-auth");
    const issuer = clerkIssuer();
    const result = await revokeSigninAccess({ issuer, userId: target.id, actorId: actor.id, reason: body.reason, reenrol: body.reenrol !== false && target.enabled !== false });
    res.json({ ...result, status: await getSigninAccessStatus(issuer, target.id) });
  } catch (error: any) {
    res.status(error?.name === "ZodError" ? 400 : 500).json({ message: error.message });
  }
});

// Withdraw an unclaimed first-sign-in enrolment.
crmRouter.post("/users/:userId/signin/withdraw", async (req, res) => {
  try {
    const actor = req.user as User;
    const target = await signinTargetAllowed(req, res);
    if (!target) return;
    const body = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body ?? {});
    const { withdrawSigninCohort, getSigninAccessStatus, clerkIssuer } = await import("./clerk-auth");
    const issuer = clerkIssuer();
    const withdrawn = await withdrawSigninCohort({ issuer, userId: target.id, actorId: actor.id, reason: body.reason });
    res.json({ withdrawn, status: await getSigninAccessStatus(issuer, target.id) });
  } catch (error: any) {
    res.status(error?.name === "ZodError" ? 400 : 500).json({ message: error.message });
  }
});

// Re-sync / rebind a member's Dot link by email. Reuses the existing Dot
// provisioning machinery rather than adding a new client path.
crmRouter.post("/users/:userId/oxio/rebind", async (req, res) => {
  try {
    const { rebindUserByEmail } = await import("./oxio-provisioning");
    const result = await rebindUserByEmail(req.params.userId);
    const updated = await storage.getUser(req.params.userId);
    res.json({ ...result, user: updated });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/oxio/retry", async (req, res) => {
  try {
    const { provisionUser } = await import("./oxio-provisioning");
    const result = await provisionUser(req.params.userId);
    const updated = await storage.getUser(req.params.userId);
    res.json({ ...result, user: updated });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.delete("/users/:userId", async (req, res) => {
  try {
    const userId = req.params.userId;
    const target = await storage.getUser(userId);
    if (target?.role === "brandadmin" && getEffectiveRole(req) !== "owner") {
      return res.status(403).json({message:"Only an unrestricted Owner may delete a BrandAdmin account"});
    }
    // Basic protection against self-deletion
    if (userId === (req.user as any)?.id) {
      return res.status(400).json({ message: "Cannot delete your own account" });
    }
    
    // In a real app, we might want to check for dependencies or do a soft delete.
    // For now, we'll implement a simple delete.
    const success = await storage.deleteUser(userId);
    if (!success) return res.status(404).json({ message: "User not found" });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/users/:userId/profile", async (req, res) => {
  try {
    const profile = await storage.getUserProfile(req.params.userId);
    res.json(profile || null);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.put("/users/:userId/profile", async (req, res) => {
  try {
    const data = insertUserProfileSchema.parse({ ...req.body, userId: req.params.userId });
    const profile = await storage.upsertUserProfile(data);
    await notifyUser(req.params.userId, {
      category: "account_profile",
      title: "Profile updated",
      message: "Your profile information was updated.",
      icon: "User",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json(profile);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.get("/users/:userId/addresses", async (req, res) => {
  try {
    const addresses = await storage.getUserAddresses(req.params.userId);
    res.json(addresses);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/addresses", async (req, res) => {
  try {
    const data = insertUserAddressSchema.parse({ ...req.body, userId: req.params.userId });
    const address = await storage.createUserAddress(data);
    await notifyUser(req.params.userId, {
      category: "account_profile",
      title: "Address added",
      message: "A new address was added to your account.",
      icon: "MapPin",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json(address);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.put("/users/:userId/addresses/:addressId", async (req, res) => {
  try {
    const address = await storage.updateUserAddress(
      parseInt(req.params.addressId),
      { ...req.body, userId: req.params.userId }
    );
    await notifyUser(req.params.userId, {
      category: "account_profile",
      title: "Address updated",
      message: "An address on your account was updated.",
      icon: "MapPin",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json(address);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.delete("/users/:userId/addresses/:addressId", async (req, res) => {
  try {
    await storage.deleteUserAddress(parseInt(req.params.addressId));
    await notifyUser(req.params.userId, {
      category: "account_profile",
      title: "Address removed",
      message: "An address was removed from your account.",
      icon: "MapPin",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/users/:userId/preferences", async (req, res) => {
  try {
    const preferences = await storage.getUserPreferencesData(req.params.userId);
    res.json(preferences || null);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.put("/users/:userId/preferences", async (req, res) => {
  try {
    const data = insertUserPreferencesSchema.parse({ ...req.body, userId: req.params.userId });
    const preferences = await storage.upsertUserPreferences(data);
    await notifyUser(req.params.userId, {
      category: "account_profile",
      title: "Preferences updated",
      message: "Your account preferences were updated.",
      icon: "Settings",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json(preferences);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.get("/tickets", async (req, res) => {
  try {
    const filters: any = {};
    if (req.query.status) filters.status = req.query.status;
    if (req.query.priority) filters.priority = req.query.priority;
    if (req.query.category) filters.category = req.query.category;
    if (req.query.userId) filters.userId = req.query.userId;
    if (req.query.assignedTo) filters.assignedTo = req.query.assignedTo;
    const tickets = await storage.getAllSupportTickets(filters);
    res.json(tickets);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/tickets/stats", async (_req, res) => {
  try {
    const stats = await storage.getSupportTicketStats();
    res.json(stats);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/tickets/:ticketId", async (req, res) => {
  try {
    const ticket = await storage.getSupportTicket(parseInt(req.params.ticketId));
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    const comments = await storage.getTicketComments(ticket.id);
    res.json({ ticket, comments });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/tickets", async (req, res) => {
  try {
    const data = insertSupportTicketSchema.parse(req.body);
    const ticket = await storage.createSupportTicket(data);
    res.json(ticket);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.put("/tickets/:ticketId", async (req, res) => {
  try {
    const ticketId = parseInt(req.params.ticketId);
    const data = updateSupportTicketSchema.parse(req.body);
    const existing = await storage.getSupportTicket(ticketId);
    const ticket = await storage.updateSupportTicket(ticketId, data);
    if (existing && data.status && data.status !== existing.status) {
      await notifyUser(existing.userId, {
        category: "account_support",
        title: "Support ticket updated",
        message: `Your ticket "${existing.subject}" is now ${data.status}.`,
        icon: "LifeBuoy",
        metadata: { ticketId, redirectUrl: "/me/support" },
      });
    }
    res.json(ticket);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.post("/tickets/:ticketId/comments", async (req, res) => {
  try {
    const ticketId = parseInt(req.params.ticketId);
    const data = insertTicketCommentSchema.parse({
      ...req.body,
      ticketId,
      authorId: (req.user as any).id,
    });
    const comment = await storage.createTicketComment(data);
    if (!comment.isInternal) {
      const ticket = await storage.getSupportTicket(ticketId);
      if (ticket) {
        await notifyUser(ticket.userId, {
          category: "account_support",
          title: "New reply on your support ticket",
          message: `There's a new reply on your ticket "${ticket.subject}".`,
          icon: "LifeBuoy",
          metadata: { ticketId, redirectUrl: "/me/support" },
        });
      }
    }
    res.json(comment);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.get("/tickets/:ticketId/comments", async (req, res) => {
  try {
    const comments = await storage.getTicketComments(parseInt(req.params.ticketId));
    res.json(comments);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// User Subscriptions
// ======================================
crmRouter.get("/users/:userId/subscriptions", async (req, res) => {
  try {
    const subscriptions = await storage.getUserSubscriptionsWithPlans(req.params.userId);
    res.json(subscriptions);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/subscriptions", async (req, res) => {
  try {
    const data = insertUserSubscriptionSchema.parse({ ...req.body, userId: req.params.userId });
    const subscription = await storage.createUserSubscription(data);
    await notifyUser(req.params.userId, {
      category: "account_subscription",
      title: "Subscription created",
      message: "A new subscription was added to your account.",
      icon: "Smartphone",
      metadata: { subscriptionId: subscription.id, redirectUrl: "/me/plans" },
    });
    res.json(subscription);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.put("/users/:userId/subscriptions/:subId", async (req, res) => {
  try {
    const subscription = await storage.updateUserSubscription(parseInt(req.params.subId), req.body);
    await notifyUser(req.params.userId, {
      category: "account_subscription",
      title: "Subscription updated",
      message: "Your subscription was updated.",
      icon: "Smartphone",
      metadata: { subscriptionId: parseInt(req.params.subId), redirectUrl: "/me/plans" },
    });
    res.json(subscription);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/subscriptions/:subId/cancel", async (req, res) => {
  try {
    const subscription = await storage.cancelUserSubscription(parseInt(req.params.subId));
    await notifyUser(req.params.userId, {
      category: "account_subscription",
      title: "Subscription cancelled",
      message: "Your subscription was cancelled.",
      icon: "Smartphone",
      metadata: { subscriptionId: parseInt(req.params.subId), redirectUrl: "/me/plans" },
    });
    res.json(subscription);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Per-user tabs on the admin member profile. An empty list is a normal
// "nothing recorded yet" answer, not an error.
crmRouter.get("/users/:userId/tickets", async (req, res) => {
  try {
    res.json(await storage.getUserSupportTickets(req.params.userId));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/users/:userId/devices", async (req, res) => {
  try {
    const rows = await storageObj.getDeviceHistoryByUser(req.params.userId);
    res.json(rows.map((row: any) => ({
      id: row.id,
      deviceModel: [row.make, row.model].filter(Boolean).join(" ") || "Unknown device",
      imei: row.imei,
      isActive: row.status === "active",
      status: row.status,
      activatedAt: row.firstSeenAt instanceof Date && !Number.isNaN(row.firstSeenAt.getTime()) ? row.firstSeenAt.toISOString() : null,
      deactivatedAt: row.deactivatedAt instanceof Date && !Number.isNaN(row.deactivatedAt.getTime()) ? row.deactivatedAt.toISOString() : null,
    })));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Subscription Events
// ======================================
crmRouter.get("/users/:userId/subscription-events", async (req, res) => {
  try {
    const events = await storage.getSubscriptionEventsByUserId(req.params.userId);
    const enriched = await Promise.all(events.map(async (event) => {
      let actorName: string | null = null;
      if (event.actorId) {
        const actor = await storage.getUser(event.actorId);
        actorName = actor?.name || null;
      }
      return { ...event, actorName };
    }));
    res.json(enriched);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Usage Records
// ======================================
crmRouter.get("/users/:userId/usage", async (req, res) => {
  try {
    const subId = req.query.subscriptionId ? parseInt(req.query.subscriptionId as string) : undefined;
    const records = await storage.getUserUsageRecords(req.params.userId, subId);
    res.json(records);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/users/:userId/usage/summary/:subscriptionId", async (req, res) => {
  try {
    const summary = await storage.getUsageSummary(req.params.userId, parseInt(req.params.subscriptionId));
    res.json(summary);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/usage", async (req, res) => {
  try {
    const data = insertUsageRecordSchema.parse({ ...req.body, userId: req.params.userId });
    const record = await storage.createUsageRecord(data);
    res.json(record);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Payments
// ======================================
crmRouter.get("/users/:userId/payments", async (req, res) => {
  try {
    const paymentsList = await storage.getUserPayments(req.params.userId);
    res.json(paymentsList);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/payments", async (req, res) => {
  try {
    const data = insertPaymentSchema.parse({ ...req.body, userId: req.params.userId });
    const payment = await storage.createPayment(data);
    const { triggerReevaluate } = await import("./storage-risk");
    triggerReevaluate("payment_created");
    res.json(payment);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Payment Methods
// ======================================
crmRouter.get("/users/:userId/payment-methods", async (req, res) => {
  try {
    const methods = await storage.getUserPaymentMethods(req.params.userId);
    res.json(methods);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/payment-methods", async (req, res) => {
  try {
    const data = insertPaymentMethodSchema.parse({ ...req.body, userId: req.params.userId });
    const method = await storage.createPaymentMethod(data);
    await notifyUser(req.params.userId, {
      category: "account_payment",
      title: "Payment method added",
      message: "A new payment method was added to your account.",
      icon: "CreditCard",
      metadata: { redirectUrl: "/me/billing" },
    });
    res.json(method);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.put("/users/:userId/payment-methods/:methodId", async (req, res) => {
  try {
    const method = await storage.updatePaymentMethod(
      parseInt(req.params.methodId),
      req.params.userId,
      req.body
    );
    if (!method) {
      return res.status(404).json({ message: "Payment method not found" });
    }
    await notifyUser(req.params.userId, {
      category: "account_payment",
      title: "Payment method updated",
      message: "A payment method on your account was updated.",
      icon: "CreditCard",
      metadata: { redirectUrl: "/me/billing" },
    });
    res.json(method);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.delete("/users/:userId/payment-methods/:methodId", async (req, res) => {
  try {
    const deleted = await storage.deletePaymentMethod(
      parseInt(req.params.methodId),
      req.params.userId
    );
    if (!deleted) {
      return res.status(404).json({ message: "Payment method not found" });
    }
    await notifyUser(req.params.userId, {
      category: "account_payment",
      title: "Payment method removed",
      message: "A payment method was removed from your account.",
      icon: "CreditCard",
      metadata: { redirectUrl: "/me/billing" },
    });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Invoices & Statements
// ======================================
crmRouter.get("/users/:userId/invoices", async (req, res) => {
  try {
    const type = req.query.type as string | undefined;
    const invoiceList = await storage.getUserInvoices(req.params.userId, type);
    res.json(invoiceList);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/invoices", async (req, res) => {
  try {
    const invoiceNumber = req.body.type === "statement"
      ? await storage.generateStatementNumber()
      : await storage.generateInvoiceNumber();
    const data = insertInvoiceSchema.parse({
      ...req.body,
      userId: req.params.userId,
      invoiceNumber,
    });
    const invoice = await storage.createInvoice(data);
    res.json(invoice);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.put("/users/:userId/invoices/:invoiceId", async (req, res) => {
  try {
    const invoice = await storage.updateInvoice(parseInt(req.params.invoiceId), req.body);
    res.json(invoice);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/invoices/:invoiceId/send", async (req, res) => {
  try {
    const invoice = await storage.sendInvoice(parseInt(req.params.invoiceId));
    res.json(invoice);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/users/:userId/invoices/generate-statement", async (req, res) => {
  try {
    const statementNumber = await storage.generateStatementNumber();
    const { periodStart, periodEnd } = req.body;
    
    const paymentsList = await storage.getUserPayments(req.params.userId);
    const filteredPayments = paymentsList.filter(p => {
      if (p.paymentMode !== "live" || p.settlementStatus !== "settled") return false;
      const paidAt = p.paidAt ? new Date(p.paidAt) : null;
      if (!paidAt) return false;
      if (periodStart && paidAt < new Date(periodStart)) return false;
      if (periodEnd && paidAt > new Date(periodEnd)) return false;
      return true;
    });
    
    const totalAmount = filteredPayments.reduce((sum, p) => sum + parseFloat(p.amount), 0);
    
    const lineItems = filteredPayments.map(p => ({
      description: p.description || "Payment",
      quantity: 1,
      unitPrice: parseFloat(p.amount),
      amount: parseFloat(p.amount),
      date: p.paidAt,
    }));
    
    const data = insertInvoiceSchema.parse({
      userId: req.params.userId,
      invoiceNumber: statementNumber,
      type: "statement",
      status: "sent",
      amount: String(totalAmount),
      tax: "0",
      totalAmount: String(totalAmount),
      currency: "USD",
      periodStart: periodStart ? new Date(periodStart) : null,
      periodEnd: periodEnd ? new Date(periodEnd) : null,
      sentAt: new Date(),
      lineItems,
    });
    
    const statement = await storage.createInvoice(data);
    res.json(statement);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.get("/users/:userId/notifications", async (req, res) => {
  try {
    const notifs = await storage.getAllNotificationsForUser(req.params.userId);
    res.json(notifs);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/groups", async (_req, res) => {
  try {
    const groupsList = await storage.getGroups();
    res.json(groupsList);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/groups/:groupId", async (req, res) => {
  try {
    const group = await storage.getGroup(req.params.groupId);
    if (!group) return res.status(404).json({ message: "Group not found" });
    res.json(group);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.post("/groups", async (req, res) => {
  try {
    const createSchema = insertGroupSchema.extend({
      status: z.enum(["active", "inactive"]).default("active"),
    });
    const data = createSchema.parse(req.body);
    const group = await storage.createGroup(data);
    res.status(201).json(group);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.put("/groups/:groupId", async (req, res) => {
  try {
    const updateSchema = z.object({
      name: z.string().optional(),
      description: z.string().nullable().optional(),
      status: z.enum(["active", "inactive"]).optional(),
    });
    const data = updateSchema.parse(req.body);
    const updated = await storage.updateGroup(req.params.groupId, data);
    if (!updated) return res.status(404).json({ message: "Group not found" });
    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

crmRouter.delete("/groups/:groupId", async (req, res) => {
  try {
    const deleted = await storage.deleteGroup(req.params.groupId);
    if (!deleted) return res.status(404).json({ message: "Group not found" });
    res.json({ message: "Group deleted" });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/groups/:groupId/members", async (req, res) => {
  try {
    const members = await storage.getGroupMembers(req.params.groupId);
    res.json(members);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.put("/users/:userId/group", async (req, res) => {
  try {
    const schema = z.object({ groupId: z.string().nullable() });
    const { groupId } = schema.parse(req.body);
    if (groupId) {
      const group = await storage.getGroup(groupId);
      if (!group) return res.status(400).json({ message: "Group not found" });
    }
    const updated = await storage.assignUserToGroup(req.params.userId, groupId);
    if (!updated) return res.status(404).json({ message: "User not found" });
    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Orders Management
// ======================================
crmRouter.get("/orders", async (req, res) => {
  try {
    const options = {
      limit: req.query.limit ? parseInt(req.query.limit as string) : 25,
      offset: req.query.offset ? parseInt(req.query.offset as string) : 0,
      status: req.query.status as string | undefined,
      orderType: req.query.orderType as string | undefined,
      source: req.query.source as string | undefined,
      userId: req.query.userId as string | undefined,
      search: req.query.search as string | undefined,
      sortBy: req.query.sortBy as string | undefined,
      sortDirection: req.query.sortDirection as string | undefined,
    };
    const result = await storage.getOrders(options);
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/orders/stats", async (_req, res) => {
  try {
    const stats = await storage.getOrderStats();
    res.json(stats);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.get("/orders/:orderId", async (req, res) => {
  try {
    const order = await storage.getOrder(parseInt(req.params.orderId));
    if (!order) return res.status(404).json({ message: "Order not found" });
    res.json(order);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

crmRouter.put("/orders/:orderId", async (req, res) => {
  try {
    const orderId = parseInt(req.params.orderId);
    const existing = await storage.getOrder(orderId);
    if (!existing) return res.status(404).json({ message: "Order not found" });

    const updateSchema = z.object({
      status: z.enum(["pending", "processing", "completed", "failed", "cancelled"]).optional(),
      notes: z.string().optional(),
      failureReason: z.string().optional(),
    });
    const data = updateSchema.parse(req.body);
    if (
      existing.orderType === "plan_order_staff_activation" &&
      data.status &&
      data.status !== existing.status
    ) {
      return res.status(409).json({
        message: "Staff activation orders can only change status through carrier reconciliation.",
      });
    }

    let order;
    if (data.status === "completed") {
      order = await storage.completeOrder(orderId);
      if (data.notes) order = await storage.updateOrder(orderId, { notes: data.notes });
    } else if (data.status === "failed") {
      order = await storage.failOrder(orderId, data.failureReason || "Failed by admin");
      if (data.notes) order = await storage.updateOrder(orderId, { notes: data.notes });
    } else {
      order = await storage.updateOrder(orderId, data);
    }
    res.json(order);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});
