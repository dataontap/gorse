import { Router, Request, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireAdmin } from "../middleware/auth";
import { samlService } from "./saml-service";
import { oidcService } from "./oidc-service";
import * as ssoStorage from "./sso-storage";
import {
  enterpriseTenantValidationSchema,
  tenantCertificateValidationSchema,
  ssoAttributeMappingValidationSchema,
} from "@shared/schema";
import { sanitizeReturnTo } from "../return-to";

const router = Router();

// ============================================
// IdP Templates Routes
// ============================================

router.get("/api/admin/sso/idp-templates", requireAdmin, async (req: Request, res: Response) => {
  try {
    const templates = await ssoStorage.getAllIdpTemplates();
    res.json(templates);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/api/admin/sso/idp-templates/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const template = await ssoStorage.getIdpTemplateById(req.params.id);
    if (!template) {
      return res.status(404).json({ message: "Template not found" });
    }
    res.json(template);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ============================================
// Enterprise Tenants Routes
// ============================================

router.get("/api/admin/sso/tenants", requireAdmin, async (req: Request, res: Response) => {
  try {
    const tenants = await ssoStorage.getAllEnterpriseTenants();
    res.json(tenants);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/api/admin/sso/tenants/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const tenant = await ssoStorage.getEnterpriseTenantById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ message: "Tenant not found" });
    }
    res.json(tenant);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

router.post("/api/admin/sso/tenants", requireAdmin, async (req: Request, res: Response) => {
  try {
    const validatedData = enterpriseTenantValidationSchema.parse(req.body);
    
    // Check if domain already exists
    const existingTenant = await ssoStorage.getEnterpriseTenantByDomain(validatedData.domainName);
    if (existingTenant) {
      return res.status(400).json({ message: "A tenant with this domain already exists" });
    }

    const tenant = await ssoStorage.createEnterpriseTenant({
      ...validatedData,
      createdBy: (req.user as any)?.id,
    });

    // Log config change
    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "config_change",
      eventCategory: "configuration",
      status: "success",
      actorUserId: (req.user as any)?.id,
      ipAddress: req.ip || req.socket.remoteAddress,
      userAgent: req.headers["user-agent"],
      metadata: { action: "create_tenant" },
    });

    res.status(201).json(tenant);
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: "Validation error", errors: error.errors });
    }
    res.status(500).json({ message: error.message });
  }
});

router.patch("/api/admin/sso/tenants/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const tenant = await ssoStorage.getEnterpriseTenantById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ message: "Tenant not found" });
    }

    const validatedData = enterpriseTenantValidationSchema.partial().parse(req.body);
    const updatedTenant = await ssoStorage.updateEnterpriseTenant(req.params.id, validatedData);

    // Log config change
    await ssoStorage.logSsoEvent({
      tenantId: req.params.id,
      eventType: "config_change",
      eventCategory: "configuration",
      status: "success",
      actorUserId: (req.user as any)?.id,
      ipAddress: req.ip || req.socket.remoteAddress,
      userAgent: req.headers["user-agent"],
      metadata: { action: "update_tenant", changes: Object.keys(validatedData) },
    });

    res.json(updatedTenant);
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: "Validation error", errors: error.errors });
    }
    res.status(500).json({ message: error.message });
  }
});

router.delete("/api/admin/sso/tenants/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const tenant = await ssoStorage.getEnterpriseTenantById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ message: "Tenant not found" });
    }

    await ssoStorage.deleteEnterpriseTenant(req.params.id);

    // Log config change
    await ssoStorage.logSsoEvent({
      tenantId: req.params.id,
      eventType: "config_change",
      eventCategory: "configuration",
      status: "success",
      actorUserId: (req.user as any)?.id,
      ipAddress: req.ip || req.socket.remoteAddress,
      userAgent: req.headers["user-agent"],
      metadata: { action: "delete_tenant", tenantName: tenant.tenantName },
    });

    res.json({ message: "Tenant deleted successfully" });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ============================================
// Certificate Management Routes
// ============================================

router.get("/api/admin/sso/tenants/:tenantId/certificates", requireAdmin, async (req: Request, res: Response) => {
  try {
    const certificates = await ssoStorage.getTenantCertificates(req.params.tenantId);
    res.json(certificates);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

router.post("/api/admin/sso/tenants/:tenantId/certificates", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { pemData, certificateType, certificatePurpose = "sp", isPrimary = false } = req.body;

    // Parse and validate certificate
    const certInfo = samlService.parseCertificate(pemData);

    const certificate = await ssoStorage.createTenantCertificate({
      tenantId: req.params.tenantId,
      certificateType,
      certificatePurpose,
      thumbprint: certInfo.thumbprint,
      serialNumber: certInfo.serialNumber,
      subject: certInfo.subject,
      issuer: certInfo.issuer,
      pemData,
      privateKeyEncrypted: req.body.privateKey, // Note: In production, encrypt this
      validFrom: certInfo.validFrom,
      validTo: certInfo.validTo,
      keySize: certInfo.keySize,
      signatureAlgorithm: certInfo.signatureAlgorithm,
      isActive: true,
      isPrimary,
      uploadedBy: (req.user as any)?.id,
    });

    // Log certificate upload
    await ssoStorage.logSsoEvent({
      tenantId: req.params.tenantId,
      eventType: "certificate_upload",
      eventCategory: "security",
      status: "success",
      actorUserId: (req.user as any)?.id,
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { 
        thumbprint: certInfo.thumbprint,
        certificateType,
        validTo: certInfo.validTo,
      },
    });

    res.status(201).json(certificate);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

router.post("/api/admin/sso/tenants/:tenantId/certificates/generate", requireAdmin, async (req: Request, res: Response) => {
  try {
    const tenant = await ssoStorage.getEnterpriseTenantById(req.params.tenantId);
    if (!tenant) {
      return res.status(404).json({ message: "Tenant not found" });
    }

    const { certificateType = "signing", keySize = 4096 } = req.body;

    // Generate new certificate
    const certData = samlService.generateSpCertificate(tenant.tenantName, keySize);

    // Store certificate
    const certificate = await ssoStorage.createTenantCertificate({
      tenantId: req.params.tenantId,
      certificateType,
      certificatePurpose: "sp",
      thumbprint: certData.thumbprint,
      pemData: certData.certificate,
      privateKeyEncrypted: certData.privateKey, // Note: In production, encrypt this
      validFrom: new Date(),
      validTo: certData.validTo,
      keySize,
      signatureAlgorithm: "SHA256withRSA",
      isActive: true,
      isPrimary: true,
      uploadedBy: (req.user as any)?.id,
    });

    // Log certificate generation
    await ssoStorage.logSsoEvent({
      tenantId: req.params.tenantId,
      eventType: "certificate_upload",
      eventCategory: "security",
      status: "success",
      actorUserId: (req.user as any)?.id,
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { 
        action: "generate",
        thumbprint: certData.thumbprint,
        certificateType,
        keySize,
      },
    });

    res.status(201).json({
      certificate,
      publicCertificate: certData.certificate,
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

router.delete("/api/admin/sso/tenants/:tenantId/certificates/:certId", requireAdmin, async (req: Request, res: Response) => {
  try {
    await ssoStorage.deleteTenantCertificate(req.params.certId);
    res.json({ message: "Certificate deleted successfully" });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ============================================
// Attribute Mapping Routes
// ============================================

router.get("/api/admin/sso/tenants/:tenantId/mappings", requireAdmin, async (req: Request, res: Response) => {
  try {
    const mappings = await ssoStorage.getAttributeMappings(req.params.tenantId);
    res.json(mappings);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

router.put("/api/admin/sso/tenants/:tenantId/mappings", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { mappings } = req.body;
    
    // Validate each mapping
    const validatedMappings = mappings.map((m: any) => 
      ssoAttributeMappingValidationSchema.omit({ tenantId: true }).parse(m)
    );

    const updatedMappings = await ssoStorage.bulkUpdateAttributeMappings(
      req.params.tenantId,
      validatedMappings
    );

    // Log config change
    await ssoStorage.logSsoEvent({
      tenantId: req.params.tenantId,
      eventType: "config_change",
      eventCategory: "configuration",
      status: "success",
      actorUserId: (req.user as any)?.id,
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { action: "update_mappings", count: validatedMappings.length },
    });

    res.json(updatedMappings);
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: "Validation error", errors: error.errors });
    }
    res.status(500).json({ message: error.message });
  }
});

// ============================================
// SCIM Token Management Routes
// ============================================

router.post("/api/admin/sso/tenants/:tenantId/rotate-scim-token", requireAdmin, async (req: Request, res: Response) => {
  try {
    const tenant = await ssoStorage.getEnterpriseTenantById(req.params.tenantId);
    if (!tenant) {
      return res.status(404).json({ message: "Tenant not found" });
    }

    const token = await ssoStorage.generateScimToken(req.params.tenantId);

    // Log token rotation
    await ssoStorage.logSsoEvent({
      tenantId: req.params.tenantId,
      eventType: "token_rotation",
      eventCategory: "security",
      status: "success",
      actorUserId: (req.user as any)?.id,
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { action: "rotate_scim_token" },
    });

    res.json({ 
      token,
      message: "SCIM token generated. Please save this token securely - it will not be shown again.",
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ============================================
// IdP Metadata Import/Parse Routes
// ============================================

router.post("/api/admin/sso/tenants/:tenantId/import-metadata", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { metadataXml } = req.body;

    if (!metadataXml) {
      return res.status(400).json({ message: "Metadata XML is required" });
    }

    // Parse the metadata
    const parsed = samlService.parseIdpMetadata(metadataXml);

    // Update tenant with parsed values
    const tenant = await ssoStorage.updateEnterpriseTenant(req.params.tenantId, {
      idpMetadataXml: metadataXml,
      idpEntityId: parsed.entityId,
      idpSsoUrl: parsed.ssoUrl,
      idpSloUrl: parsed.sloUrl || null,
    });

    // Store IdP signing certificate if found
    if (parsed.signingCert) {
      try {
        const certInfo = samlService.parseCertificate(parsed.signingCert);
        await ssoStorage.createTenantCertificate({
          tenantId: req.params.tenantId,
          certificateType: "idp_signing",
          certificatePurpose: "idp",
          thumbprint: certInfo.thumbprint,
          serialNumber: certInfo.serialNumber,
          subject: certInfo.subject,
          issuer: certInfo.issuer,
          pemData: parsed.signingCert,
          validFrom: certInfo.validFrom,
          validTo: certInfo.validTo,
          keySize: certInfo.keySize,
          signatureAlgorithm: certInfo.signatureAlgorithm,
          isActive: true,
          isPrimary: true,
          uploadedBy: (req.user as any)?.id,
        });
      } catch (certError) {
        console.warn("Could not parse IdP certificate:", certError);
      }
    }

    res.json({
      message: "Metadata imported successfully",
      parsed,
      tenant,
    });
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

router.post("/api/admin/sso/discover-oidc", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { issuerUrl } = req.body;

    if (!issuerUrl) {
      return res.status(400).json({ message: "Issuer URL is required" });
    }

    const config = await oidcService.discoverOidcConfig(issuerUrl);
    res.json(config);
  } catch (error: any) {
    res.status(400).json({ message: `Failed to discover OIDC configuration: ${error.message}` });
  }
});

// ============================================
// Audit Logs Routes
// ============================================

router.get("/api/admin/sso/audit-logs", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { 
      tenantId, 
      eventType, 
      status, 
      startDate, 
      endDate,
      limit = "50",
      offset = "0",
    } = req.query;

    const result = await ssoStorage.getSsoAuditEvents(
      tenantId as string | undefined,
      {
        eventType: eventType as string | undefined,
        status: status as string | undefined,
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
        limit: parseInt(limit as string),
        offset: parseInt(offset as string),
      }
    );

    res.json(result);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/api/admin/sso/analytics", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { tenantId, days = "30" } = req.query;

    const analytics = await ssoStorage.getSsoAnalytics(
      tenantId as string | undefined,
      parseInt(days as string)
    );

    res.json(analytics);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ============================================
// Public SSO Tenant Lookup (login page)
// ============================================

// Rate-limited: this is an unauthenticated surface that could otherwise be
// used to enumerate tenant slugs/domains.
const ssoLookupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { code: "rate_limited", message: "Too many lookups. Please try again later." },
});

// Given an org slug or a work email/domain, return only whether SSO is
// available and where to redirect. Never leaks tenant configuration.
router.post("/api/sso/lookup", ssoLookupLimiter, async (req: Request, res: Response) => {
  try {
    const raw = typeof req.body?.identifier === "string" ? req.body.identifier.trim().toLowerCase() : "";
    if (!raw || raw.length > 254) {
      return res.status(400).json({ code: "invalid_identifier", message: "Enter your organization ID or work email." });
    }

    // Accept an email ("user@acme.com"), a domain ("acme.com"), or a slug.
    let identifier = raw;
    if (identifier.includes("@")) {
      identifier = identifier.split("@").pop() || "";
    }

    let tenant = await ssoStorage.getEnterpriseTenantBySlug(identifier);
    if (!tenant) {
      tenant = await ssoStorage.getEnterpriseTenantByDomain(identifier);
    }

    // One generic response for "unknown" and "not enabled" so callers can't
    // distinguish configured-but-suspended tenants from nonexistent ones.
    const ssoReady = tenant && isTenantLoginEligible(tenant) && tenant.metadataUrlSlug;
    if (!ssoReady || !tenant) {
      return res.status(404).json({
        code: "sso_unavailable",
        message: "We couldn't find single sign-on for that organization. Check the ID or contact your administrator.",
      });
    }

    const protocol = tenant.protocol === "OIDC" ? "oidc" : "saml";
    return res.json({
      ssoEnabled: true,
      protocol: tenant.protocol,
      loginUrl: `/api/sso/${encodeURIComponent(tenant.metadataUrlSlug!)}/${protocol}/login`,
    });
  } catch (error: any) {
    console.error("[SSO] lookup failed:", error?.message || error);
    res.status(500).json({ code: "internal_error", message: "Something went wrong. Please try again." });
  }
});

// Tenant lifecycle gate for every public login/callback path. Lookup hiding a
// suspended tenant is not enough — the slug is guessable, so each SSO route
// must fail closed on status (and protocol) itself.
export function isTenantLoginEligible(tenant: { status?: string | null } | undefined | null): boolean {
  return !!tenant && (tenant.status === "active" || tenant.status === "testing");
}

async function requireLoginEligibleTenant(
  req: Request,
  res: Response,
  expectedProtocol: "SAML2" | "OIDC",
): Promise<import("@shared/schema").EnterpriseTenant | null> {
  const tenant = await ssoStorage.getEnterpriseTenantBySlug(req.params.tenantSlug);
  if (!tenant || !isTenantLoginEligible(tenant) || tenant.protocol !== expectedProtocol) {
    res.redirect("/login?error=sso_unavailable");
    return null;
  }
  return tenant;
}

// Legacy tenant SAML/OIDC completion. Browser authentication moved to
// Replit-managed Clerk (server/clerk-auth.ts): application sessions are only
// ever derived from a verified Clerk identity, so this path can no longer
// issue one. The IdP handshake itself still runs (metadata, ACS/callback
// validation, SLO bookkeeping stays intact), but a successful assertion ends
// with an audited redirect to the central sign-in page. Enterprise users sign
// in through the Clerk Enterprise SSO connection configured for their domain
// (see docs/auth-clerk-cutover.md § Enterprise SSO).
//
// `returnTo` is re-sanitized so no session mutation can produce an open redirect.
export const SSO_MIGRATED_REDIRECT = "/sign-in?error=sso_migrated";

export async function establishSsoAppSession(
  req: Request,
  res: Response,
  tenant: import("@shared/schema").EnterpriseTenant,
  details: { email: string; sessionIndex: string; nameId: string; expiresAt?: Date },
  returnTo?: string | null,
): Promise<void> {
  delete (req.session as any)?.viewAsRole;
  delete (req.session as any)?.returnTo;
  try {
    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "login_failure",
      eventCategory: "authentication",
      status: "failure",
      errorMessage: "Legacy tenant SSO no longer issues application sessions; sign in through the managed identity provider.",
      metadata: { reason: "sso_migrated", sessionIndex: details.sessionIndex },
    } as any);
  } catch (auditErr) {
    console.error("[SSO] Failed to record migrated-login audit event:", auditErr);
  }
  const destination = sanitizeReturnTo(returnTo);
  res.redirect(
    destination ? `${SSO_MIGRATED_REDIRECT}&returnTo=${encodeURIComponent(destination)}` : SSO_MIGRATED_REDIRECT,
  );
}

// ============================================
// SAML SSO Endpoints (Public)
// ============================================

router.get("/api/sso/:tenantSlug/saml/metadata", async (req: Request, res: Response) => {
  try {
    const metadata = await samlService.generateSpMetadata(req.params.tenantSlug);
    res.set("Content-Type", "application/xml");
    res.send(metadata);
  } catch (error: any) {
    res.status(404).json({ message: error.message });
  }
});

router.get("/api/sso/:tenantSlug/saml/login", async (req: Request, res: Response) => {
  try {
    const tenant = await requireLoginEligibleTenant(req, res, "SAML2");
    if (!tenant) return;
    const { RelayState } = req.query;

    // Capture a sanitized deep-link destination so the ACS callback can
    // return the user to the page they originally tried to reach.
    const returnTo = sanitizeReturnTo(req.query.returnTo);
    if (returnTo) {
      (req.session as any).returnTo = returnTo;
    } else {
      delete (req.session as any).returnTo;
    }

    const { redirectUrl, id } = await samlService.createLoginRequest(
      req.params.tenantSlug,
      RelayState as string
    );

    // Store request ID in session for validation
    (req.session as any).samlRequestId = id;

    res.redirect(redirectUrl);
  } catch (error: any) {
    console.error("[SSO] SAML login failed:", error?.message || error);
    res.redirect("/login?error=sso_failed");
  }
});

router.post("/api/sso/:tenantSlug/saml/acs", async (req: Request, res: Response) => {
  try {
    const tenant = await requireLoginEligibleTenant(req, res, "SAML2");
    if (!tenant) return;
    const { SAMLResponse, RelayState } = req.body;

    // Consume the deep-link destination stored when the SAML round-trip began.
    const returnTo = sanitizeReturnTo((req.session as any).returnTo);

    const result = await samlService.processLoginResponse(
      req.params.tenantSlug,
      SAMLResponse,
      RelayState,
      req.ip || req.socket.remoteAddress,
      req.headers["user-agent"]
    );

    // Establish a normal app session and land the user in the app. The SSO
    // session record (SLO bookkeeping) is written inside, after req.logIn.
    await establishSsoAppSession(req, res, tenant, {
      email: result.user.email,
      sessionIndex: result.sessionIndex,
      nameId: result.nameId,
    }, returnTo);
  } catch (error: any) {
    console.error("[SSO] SAML ACS failed:", error?.message || error);
    res.redirect("/login?error=sso_failed");
  }
});

router.get("/api/sso/:tenantSlug/saml/slo", async (req: Request, res: Response) => {
  try {
    const { nameId, sessionIndex } = req.query;
    
    if (!nameId || !sessionIndex) {
      return res.status(400).json({ message: "nameId and sessionIndex are required" });
    }

    const { redirectUrl } = await samlService.createLogoutRequest(
      req.params.tenantSlug,
      nameId as string,
      sessionIndex as string
    );

    res.redirect(redirectUrl);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ============================================
// OIDC Endpoints (Public)
// ============================================

router.get("/api/sso/:tenantSlug/oidc/login", async (req: Request, res: Response) => {
  try {
    const tenant = await requireLoginEligibleTenant(req, res, "OIDC");
    if (!tenant) return;
    const { state } = req.query;

    // Capture a sanitized deep-link destination so the OIDC callback can
    // return the user to the page they originally tried to reach.
    const returnTo = sanitizeReturnTo(req.query.returnTo);
    if (returnTo) {
      (req.session as any).returnTo = returnTo;
    } else {
      delete (req.session as any).returnTo;
    }

    const result = await oidcService.createLoginRequest(
      req.params.tenantSlug,
      state as string
    );

    // Store session state for callback validation
    (req.session as any).oidcState = result.sessionState;

    res.redirect(result.authorizationUrl);
  } catch (error: any) {
    console.error("[SSO] OIDC login failed:", error?.message || error);
    res.redirect("/login?error=sso_failed");
  }
});

router.get("/api/sso/:tenantSlug/oidc/callback", async (req: Request, res: Response) => {
  try {
    const tenant = await requireLoginEligibleTenant(req, res, "OIDC");
    if (!tenant) return;
    const sessionState = (req.session as any).oidcState;
    if (!sessionState) {
      return res.redirect("/login?error=sso_failed");
    }

    // Consume the deep-link destination stored when the OIDC round-trip began.
    const returnTo = sanitizeReturnTo((req.session as any).returnTo);

    // Build callback URL from request
    const callbackUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;

    const result = await oidcService.processCallback(
      req.params.tenantSlug,
      callbackUrl,
      sessionState,
      req.ip || req.socket.remoteAddress,
      req.headers["user-agent"]
    );

    // Clear OIDC session state
    delete (req.session as any).oidcState;

    // Establish a normal app session and land the user in the app. The SSO
    // session record (SLO bookkeeping) is written inside, after req.logIn.
    await establishSsoAppSession(req, res, tenant, {
      email: result.user.email,
      sessionIndex: `oidc-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      nameId: result.user.email,
      expiresAt: result.expiresAt,
    }, returnTo);
  } catch (error: any) {
    console.error("[SSO] OIDC callback failed:", error?.message || error);
    res.redirect("/login?error=sso_failed");
  }
});

router.get("/api/sso/:tenantSlug/oidc/logout", async (req: Request, res: Response) => {
  try {
    const { id_token } = req.query;

    if (!id_token) {
      return res.status(400).json({ message: "id_token is required" });
    }

    const logoutUrl = await oidcService.createLogoutRequest(
      req.params.tenantSlug,
      id_token as string,
      `${req.protocol}://${req.get("host")}/login`
    );

    if (logoutUrl) {
      res.redirect(logoutUrl);
    } else {
      res.redirect("/login");
    }
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

export { router as ssoRoutes };
