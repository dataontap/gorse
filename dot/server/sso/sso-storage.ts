import { db } from "@shared/db";
import { eq, desc, and, sql, gte, lte } from "drizzle-orm";
import {
  enterpriseTenants,
  tenantCertificates,
  ssoAttributeMappings,
  ssoAuditEvents,
  ssoUserSessions,
  idpTemplates,
  type InsertEnterpriseTenant,
  type InsertTenantCertificate,
  type InsertSsoAttributeMapping,
  type InsertSsoAuditEvent,
  type InsertSsoUserSession,
  type EnterpriseTenant,
  type TenantCertificate,
  type SsoAttributeMapping,
  type SsoAuditEvent,
  type IdpTemplate,
} from "@shared/schema";
import * as argon2 from "argon2";
import crypto from "crypto";

// ============================================
// IdP Templates
// ============================================

const DEFAULT_IDP_TEMPLATES = [
  {
    providerName: "azure_ad",
    displayName: "Azure AD / Entra ID",
    protocols: ["SAML2", "OIDC"],
    scimSupported: true,
    metadataUrlPattern: "https://login.microsoftonline.com/{tenant}/federationmetadata/2007-06/federationmetadata.xml",
    setupInstructions: "1. Go to Azure Portal > Azure Active Directory\n2. Navigate to Enterprise Applications\n3. Create a new application\n4. Configure SAML SSO with the SP metadata URL provided",
    sortOrder: 1,
  },
  {
    providerName: "google_workspace",
    displayName: "Google Workspace",
    protocols: ["SAML2", "OIDC"],
    scimSupported: true,
    metadataUrlPattern: null,
    setupInstructions: "1. Go to Google Admin Console\n2. Navigate to Apps > Web and mobile apps\n3. Add a custom SAML app\n4. Upload the SP metadata or configure manually",
    sortOrder: 2,
  },
  {
    providerName: "okta",
    displayName: "Okta",
    protocols: ["SAML2", "OIDC"],
    scimSupported: true,
    metadataUrlPattern: "https://{domain}.okta.com/app/{app_id}/sso/saml/metadata",
    setupInstructions: "1. Log in to Okta Admin Console\n2. Navigate to Applications > Applications\n3. Create a new SAML 2.0 application\n4. Configure SSO settings with the SP metadata",
    sortOrder: 3,
  },
  {
    providerName: "auth0",
    displayName: "Auth0",
    protocols: ["SAML2", "OIDC"],
    scimSupported: false,
    metadataUrlPattern: "https://{tenant}.auth0.com/samlp/metadata/{client_id}",
    setupInstructions: "1. Go to Auth0 Dashboard\n2. Navigate to Applications\n3. Create a new Regular Web Application\n4. Enable SAML addon and configure",
    sortOrder: 4,
  },
  {
    providerName: "aws_iam_identity_center",
    displayName: "AWS IAM Identity Center",
    protocols: ["SAML2"],
    scimSupported: true,
    metadataUrlPattern: null,
    setupInstructions: "1. Go to AWS IAM Identity Center\n2. Navigate to Applications\n3. Add a new custom SAML 2.0 application\n4. Download and upload metadata files",
    sortOrder: 5,
  },
  {
    providerName: "onelogin",
    displayName: "OneLogin",
    protocols: ["SAML2", "OIDC"],
    scimSupported: true,
    metadataUrlPattern: "https://{subdomain}.onelogin.com/saml/metadata/{app_id}",
    setupInstructions: "1. Log in to OneLogin Admin Portal\n2. Navigate to Applications\n3. Add a custom SAML application\n4. Configure with SP metadata URL",
    sortOrder: 6,
  },
  {
    providerName: "ping_identity",
    displayName: "Ping Identity",
    protocols: ["SAML2", "OIDC"],
    scimSupported: true,
    metadataUrlPattern: null,
    setupInstructions: "1. Access PingOne Admin Console\n2. Navigate to Connections > Applications\n3. Create a new SAML application\n4. Configure SSO settings",
    sortOrder: 7,
  },
  {
    providerName: "jumpcloud",
    displayName: "JumpCloud",
    protocols: ["SAML2"],
    scimSupported: true,
    metadataUrlPattern: null,
    setupInstructions: "1. Go to JumpCloud Admin Portal\n2. Navigate to SSO Applications\n3. Create a custom SAML application\n4. Configure with the provided SP details",
    sortOrder: 8,
  },
  {
    providerName: "salesforce_identity",
    displayName: "Salesforce Identity",
    protocols: ["SAML2", "OIDC"],
    scimSupported: true,
    metadataUrlPattern: null,
    setupInstructions: "1. Go to Salesforce Setup\n2. Navigate to Identity Provider\n3. Enable Salesforce as an Identity Provider\n4. Create a Connected App for SAML",
    sortOrder: 9,
  },
  {
    providerName: "shibboleth",
    displayName: "Shibboleth",
    protocols: ["SAML2"],
    scimSupported: false,
    metadataUrlPattern: null,
    setupInstructions: "1. Configure Shibboleth Identity Provider\n2. Add a new Relying Party (RP) configuration\n3. Import the SP metadata from the provided URL\n4. Configure attribute release policy for required user attributes\n5. Ensure the IdP metadata is available at your metadata URL",
    sortOrder: 10,
  },
  {
    providerName: "custom",
    displayName: "Custom / Other",
    protocols: ["SAML2", "OIDC"],
    scimSupported: false,
    metadataUrlPattern: null,
    setupInstructions: "Configure your custom identity provider using the SP metadata provided. Ensure your IdP supports SAML 2.0 or OpenID Connect.",
    sortOrder: 100,
  },
];

export async function seedIdpTemplates(): Promise<void> {
  for (const template of DEFAULT_IDP_TEMPLATES) {
    const [existing] = await db.select().from(idpTemplates).where(eq(idpTemplates.providerName, template.providerName));
    if (!existing) {
      await db.insert(idpTemplates).values(template as any);
    } else {
      await db.update(idpTemplates)
        .set(template as any)
        .where(eq(idpTemplates.providerName, template.providerName));
    }
  }
}

export async function getAllIdpTemplates(): Promise<IdpTemplate[]> {
  await seedIdpTemplates();
  return db.select().from(idpTemplates).orderBy(idpTemplates.sortOrder);
}

export async function getIdpTemplate(id: string): Promise<IdpTemplate | undefined> {
  const [template] = await db.select().from(idpTemplates).where(eq(idpTemplates.id, id));
  return template;
}

export async function getIdpTemplateByProvider(providerName: string): Promise<IdpTemplate | undefined> {
  const [template] = await db.select().from(idpTemplates).where(eq(idpTemplates.providerName, providerName));
  return template;
}

// ============================================
// Enterprise Tenants
// ============================================

export async function createEnterpriseTenant(tenant: InsertEnterpriseTenant): Promise<EnterpriseTenant> {
  const slug = tenant.metadataUrlSlug || 
    tenant.tenantName.toLowerCase().replace(/[^a-z0-9]/g, '-') + '-' + Math.random().toString(36).substring(2, 7);
  
  const [created] = await db.insert(enterpriseTenants).values({
    ...tenant,
    metadataUrlSlug: slug,
    spEntityId: tenant.spEntityId || `https://oxio-sso.replit.app/api/sso/${slug}/saml/metadata`,
    scimEndpointUrl: tenant.scimEndpointUrl || `https://oxio-sso.replit.app/api/scim/v2/${slug}`
  }).returning();
  return created;
}

export async function updateEnterpriseTenant(id: string, tenant: Partial<InsertEnterpriseTenant>): Promise<EnterpriseTenant | undefined> {
  const [updated] = await db.update(enterpriseTenants).set(tenant).where(eq(enterpriseTenants.id, id)).returning();
  return updated;
}

export async function getEnterpriseTenantById(id: string): Promise<EnterpriseTenant | undefined> {
  const [tenant] = await db.select().from(enterpriseTenants).where(eq(enterpriseTenants.id, id));
  return tenant;
}

export async function createTenantCertificate(certificate: InsertTenantCertificate): Promise<TenantCertificate> {
  const [created] = await db.insert(tenantCertificates).values(certificate).returning();
  return created;
}

export async function bulkUpdateAttributeMappings(tenantId: string, mappings: any[]): Promise<SsoAttributeMapping[]> {
  await db.delete(ssoAttributeMappings).where(eq(ssoAttributeMappings.tenantId, tenantId));
  if (mappings.length === 0) return [];
  const mappingsWithTenantId = mappings.map(m => ({ ...m, tenantId }));
  return db.insert(ssoAttributeMappings).values(mappingsWithTenantId).returning();
}

export async function getSsoAnalytics(tenantId: string | undefined, days: number): Promise<any> {
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  
  const query = db.select({
    count: sql<number>`count(*)`,
    eventType: ssoAuditEvents.eventType,
    status: ssoAuditEvents.status,
  })
  .from(ssoAuditEvents)
  .where(and(
    tenantId ? eq(ssoAuditEvents.tenantId, tenantId) : undefined,
    gte(ssoAuditEvents.occurredAt, startDate)
  ))
  .groupBy(ssoAuditEvents.eventType, ssoAuditEvents.status);

  return query;
}

export async function getIdpTemplateById(id: string): Promise<IdpTemplate | undefined> {
  const [template] = await db.select().from(idpTemplates).where(eq(idpTemplates.id, id));
  return template;
}

export async function getEnterpriseTenantByDomain(domain: string): Promise<EnterpriseTenant | undefined> {
  const [tenant] = await db.select().from(enterpriseTenants).where(eq(enterpriseTenants.domainName, domain));
  return tenant;
}

export async function getEnterpriseTenantBySlug(slug: string): Promise<EnterpriseTenant | undefined> {
  const [tenant] = await db.select().from(enterpriseTenants).where(eq(enterpriseTenants.metadataUrlSlug, slug));
  return tenant;
}

export async function getAllEnterpriseTenants(): Promise<EnterpriseTenant[]> {
  return db.select().from(enterpriseTenants).orderBy(desc(enterpriseTenants.createdAt));
}

export async function deleteEnterpriseTenant(id: string): Promise<void> {
  await db.delete(enterpriseTenants).where(eq(enterpriseTenants.id, id));
}

// ============================================
// Tenant Certificates
// ============================================

export async function addTenantCertificate(certificate: InsertTenantCertificate): Promise<TenantCertificate> {
  const [created] = await db.insert(tenantCertificates).values(certificate).returning();
  return created;
}

export async function getTenantCertificates(tenantId: string): Promise<TenantCertificate[]> {
  return db.select().from(tenantCertificates).where(eq(tenantCertificates.tenantId, tenantId)).orderBy(desc(tenantCertificates.createdAt));
}

export async function getActiveTenantCertificate(tenantId: string, type: string, purpose: string = "sp"): Promise<TenantCertificate | undefined> {
  const [cert] = await db.select()
    .from(tenantCertificates)
    .where(and(
      eq(tenantCertificates.tenantId, tenantId),
      eq(tenantCertificates.certificateType, type),
      eq(tenantCertificates.certificatePurpose, purpose)
    ))
    .orderBy(desc(tenantCertificates.createdAt));
  return cert;
}

export async function deleteTenantCertificate(id: string): Promise<void> {
  await db.delete(tenantCertificates).where(eq(tenantCertificates.id, id));
}

// ============================================
// Attribute Mappings
// ============================================

export async function setAttributeMappings(tenantId: string, mappings: InsertSsoAttributeMapping[]): Promise<SsoAttributeMapping[]> {
  await db.delete(ssoAttributeMappings).where(eq(ssoAttributeMappings.tenantId, tenantId));
  if (mappings.length === 0) return [];
  return db.insert(ssoAttributeMappings).values(mappings).returning();
}

export async function getAttributeMappings(tenantId: string): Promise<SsoAttributeMapping[]> {
  return db.select().from(ssoAttributeMappings).where(eq(ssoAttributeMappings.tenantId, tenantId));
}

// ============================================
// Audit Events
// ============================================

export async function logSsoEvent(event: InsertSsoAuditEvent): Promise<void> {
  await db.insert(ssoAuditEvents).values(event);
}

export async function logSsoAuditEvent(event: InsertSsoAuditEvent): Promise<void> {
  await db.insert(ssoAuditEvents).values(event);
}

export async function getSsoAuditEvents(tenantId?: string, options: { eventType?: string, status?: string, startDate?: Date, endDate?: Date, limit?: number, offset?: number } = {}): Promise<SsoAuditEvent[]> {
  const { eventType, status, startDate, endDate, limit = 100, offset = 0 } = options;
  
  let conditions = [];
  if (tenantId) conditions.push(eq(ssoAuditEvents.tenantId, tenantId));
  if (eventType) conditions.push(eq(ssoAuditEvents.eventType, eventType));
  if (status) conditions.push(eq(ssoAuditEvents.status, status));
  if (startDate) conditions.push(gte(ssoAuditEvents.occurredAt, startDate));
  if (endDate) conditions.push(lte(ssoAuditEvents.occurredAt, endDate));

  const query = db.select().from(ssoAuditEvents);
  
  if (conditions.length > 0) {
    query.where(and(...conditions));
  }

  return query.orderBy(desc(ssoAuditEvents.occurredAt)).limit(limit).offset(offset);
}

// ============================================
// SCIM Token Management
// ============================================

export async function generateScimToken(tenantId: string): Promise<string> {
  const rawToken = crypto.randomBytes(32).toString("hex");
  const hashedToken = await argon2.hash(rawToken);
  await db.update(enterpriseTenants).set({ scimTokenHash: hashedToken, scimTokenLastRotated: new Date() }).where(eq(enterpriseTenants.id, tenantId));
  return rawToken;
}

export async function verifyScimToken(tenantId: string, token: string): Promise<boolean> {
  const tenant = await getEnterpriseTenantById(tenantId);
  if (!tenant?.scimTokenHash) return false;
  return argon2.verify(tenant.scimTokenHash, token);
}

// ============================================
// User Sessions
// ============================================

export async function createSsoSession(session: InsertSsoUserSession): Promise<void> {
  await db.insert(ssoUserSessions).values(session);
}

export async function createSsoUserSession(session: InsertSsoUserSession): Promise<void> {
  await db.insert(ssoUserSessions).values(session);
}

export async function getSsoUserSession(sessionId: string): Promise<InsertSsoUserSession | undefined> {
  const [session] = await db.select().from(ssoUserSessions).where(eq(ssoUserSessions.id, sessionId));
  return session as InsertSsoUserSession;
}
