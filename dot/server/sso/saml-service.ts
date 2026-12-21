import * as samlify from "samlify";
import * as forge from "node-forge";
import crypto from "crypto";
import { applyAdminRegexTransform } from "./safe-transform";
import { EnterpriseTenant, TenantCertificate } from "@shared/schema";
import {
  getEnterpriseTenantBySlug,
  getActiveTenantCertificate,
  logSsoEvent,
  createSsoSession,
  getAttributeMappings,
} from "./sso-storage";

// Configure samlify with proper validation
samlify.setSchemaValidator({
  validate: async (response: string): Promise<string> => {
    // Check for basic XML structure
    if (!response || typeof response !== 'string') {
      throw new Error("Invalid SAML response: empty or not a string");
    }
    
    // Check for required SAML elements
    if (!response.includes('saml') && !response.includes('SAML')) {
      throw new Error("Invalid SAML response: missing SAML namespace");
    }
    
    // Check for potential XML injection attacks
    const dangerousPatterns = [
      /<!DOCTYPE/i,
      /<!ENTITY/i,
      /SYSTEM\s+["']/i,
      /PUBLIC\s+["']/i,
    ];
    
    for (const pattern of dangerousPatterns) {
      if (pattern.test(response)) {
        throw new Error("Invalid SAML response: potentially malicious content detected");
      }
    }
    
    // Basic well-formed XML check
    const openTags = (response.match(/<[a-zA-Z][^>]*[^/]>/g) || []).length;
    const closeTags = (response.match(/<\/[a-zA-Z][^>]*>/g) || []).length;
    const selfClosing = (response.match(/<[a-zA-Z][^>]*\/>/g) || []).length;
    
    if (Math.abs(openTags - closeTags - selfClosing) > 5) {
      throw new Error("Invalid SAML response: malformed XML structure");
    }
    
    return "validated";
  },
});

interface SAMLServiceProviderConfig {
  entityId: string;
  assertionConsumerServiceUrl: string;
  singleLogoutServiceUrl: string;
  signingCert?: string;
  signingKey?: string;
  encryptionCert?: string;
  encryptionKey?: string;
  wantAssertionsSigned?: boolean;
  wantMessageSigned?: boolean;
}

interface SAMLIdentityProviderConfig {
  entityId: string;
  singleSignOnService: string;
  singleLogoutService?: string;
  signingCert: string;
  encryptionCert?: string;
  nameIdFormat?: string;
}

interface ParsedSAMLAssertion {
  nameId: string;
  nameIdFormat: string;
  sessionIndex: string;
  attributes: Record<string, string | string[]>;
  issuer: string;
  audience: string;
  notBefore?: Date;
  notOnOrAfter?: Date;
}

interface MappedUserAttributes {
  email: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  role?: string;
  [key: string]: string | undefined;
}

export class SAMLService {
  private baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || process.env.BASE_URL || "https://localhost:5000";
  }

  /**
   * Generate SP metadata XML for a tenant
   */
  async generateSpMetadata(tenantSlug: string): Promise<string> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant) {
      throw new Error("Tenant not found");
    }

    const sp = await this.createServiceProvider(tenant);
    return sp.getMetadata();
  }

  /**
   * Create SAML login request (AuthnRequest)
   */
  async createLoginRequest(
    tenantSlug: string,
    relayState?: string
  ): Promise<{ context: string; id: string; redirectUrl: string }> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant) {
      throw new Error("Tenant not found");
    }

    if (!tenant.idpSsoUrl) {
      throw new Error("IdP SSO URL not configured");
    }

    const sp = await this.createServiceProvider(tenant);
    const idp = this.createIdentityProvider(tenant);

    const { context, id } = sp.createLoginRequest(idp, "redirect");

    let redirectUrl = tenant.idpSsoUrl;
    const separator = redirectUrl.includes("?") ? "&" : "?";
    redirectUrl += `${separator}SAMLRequest=${encodeURIComponent(context)}`;
    if (relayState) {
      redirectUrl += `&RelayState=${encodeURIComponent(relayState)}`;
    }

    // Log the login attempt
    await logSsoEvent({
      tenantId: tenant.id,
      eventType: "login_attempt",
      eventCategory: "authentication",
      status: "success",
      samlRequestId: id,
      metadata: { relayState },
    });

    return { context, id, redirectUrl };
  }

  /**
   * Process SAML response from IdP
   */
  async processLoginResponse(
    tenantSlug: string,
    samlResponse: string,
    relayState?: string,
    ipAddress?: string,
    userAgent?: string
  ): Promise<{ user: MappedUserAttributes; sessionIndex: string; nameId: string }> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant) {
      throw new Error("Tenant not found");
    }

    const sp = await this.createServiceProvider(tenant);
    const idp = this.createIdentityProvider(tenant);

    try {
      // Parse and validate the SAML response
      const parseResult = await sp.parseLoginResponse(idp, "post", {
        body: { SAMLResponse: samlResponse },
      });

      if (!parseResult.extract) {
        throw new Error("Failed to extract SAML assertion");
      }

      const { nameID, sessionIndex, attributes } = parseResult.extract;

      // Map attributes to user fields
      const mappedUser = await this.mapAttributes(tenant.id, attributes, nameID);

      // Validate required fields
      if (!mappedUser.email) {
        await logSsoEvent({
          tenantId: tenant.id,
          eventType: "login_failure",
          eventCategory: "authentication",
          status: "failure",
          errorCode: "MISSING_EMAIL",
          errorMessage: "Email attribute not found in SAML assertion",
          ipAddress,
          userAgent,
          metadata: { attributes },
        });
        throw new Error("Email attribute not found in SAML assertion");
      }

      // Log successful login
      await logSsoEvent({
        tenantId: tenant.id,
        eventType: "login_success",
        eventCategory: "authentication",
        status: "success",
        externalSubjectId: nameID,
        externalSessionId: sessionIndex,
        actorEmail: mappedUser.email,
        ipAddress,
        userAgent,
        metadata: { attributes, relayState },
      });

      return {
        user: mappedUser,
        sessionIndex: sessionIndex || crypto.randomUUID(),
        nameId: nameID,
      };
    } catch (error: any) {
      // Log failed login
      await logSsoEvent({
        tenantId: tenant.id,
        eventType: "login_failure",
        eventCategory: "authentication",
        status: "failure",
        errorCode: error.code || "SAML_ERROR",
        errorMessage: error.message,
        ipAddress,
        userAgent,
      });
      throw error;
    }
  }

  /**
   * Create Single Logout Request
   */
  async createLogoutRequest(
    tenantSlug: string,
    nameId: string,
    sessionIndex: string
  ): Promise<{ context: string; redirectUrl: string }> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant || !tenant.sloEnabled) {
      throw new Error("Tenant not found or SLO not enabled");
    }

    if (!tenant.idpSloUrl) {
      throw new Error("IdP SLO URL not configured");
    }

    const sp = await this.createServiceProvider(tenant);
    const idp = this.createIdentityProvider(tenant);

    const { context } = sp.createLogoutRequest(idp, "redirect", {
      logoutNameID: nameId,
      sessionIndex,
    });

    let redirectUrl = tenant.idpSloUrl;
    const separator = redirectUrl.includes("?") ? "&" : "?";
    redirectUrl += `${separator}SAMLRequest=${encodeURIComponent(context)}`;

    // Log logout
    await logSsoEvent({
      tenantId: tenant.id,
      eventType: "logout",
      eventCategory: "authentication",
      status: "success",
      externalSubjectId: nameId,
      externalSessionId: sessionIndex,
    });

    return { context, redirectUrl };
  }

  /**
   * Process Single Logout Response
   */
  async processLogoutResponse(
    tenantSlug: string,
    samlResponse: string
  ): Promise<void> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant) {
      throw new Error("Tenant not found");
    }

    const sp = await this.createServiceProvider(tenant);
    const idp = this.createIdentityProvider(tenant);

    await sp.parseLogoutResponse(idp, "post", {
      body: { SAMLResponse: samlResponse },
    });

    await logSsoEvent({
      tenantId: tenant.id,
      eventType: "slo",
      eventCategory: "authentication",
      status: "success",
    });
  }

  /**
   * Validate and parse X.509 certificate
   */
  parseCertificate(pemData: string): {
    thumbprint: string;
    serialNumber: string;
    subject: string;
    issuer: string;
    validFrom: Date;
    validTo: Date;
    keySize: number;
    signatureAlgorithm: string;
  } {
    // Clean up PEM data
    const cleanPem = pemData.trim();
    let cert: forge.pki.Certificate;

    try {
      cert = forge.pki.certificateFromPem(cleanPem);
    } catch (error) {
      throw new Error("Invalid certificate format. Please provide a valid X.509 certificate in PEM format.");
    }

    // Get the public key to determine key size
    const publicKey = cert.publicKey as forge.pki.rsa.PublicKey;
    const keySize = publicKey.n.bitLength();

    // Validate minimum key size (RSA 2048-bit)
    if (keySize < 2048) {
      throw new Error(`Certificate key size (${keySize} bits) is below the minimum requirement of 2048 bits.`);
    }

    // Calculate SHA-256 thumbprint
    const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
    const md = forge.md.sha256.create();
    md.update(der);
    const thumbprint = md.digest().toHex().toUpperCase();

    // Get signature algorithm
    const signatureAlgorithm = cert.signatureOid;
    const signatureAlgorithmName = this.getSignatureAlgorithmName(signatureAlgorithm);

    // Validate signature algorithm
    if (!signatureAlgorithmName.includes("SHA256") && !signatureAlgorithmName.includes("SHA384") && !signatureAlgorithmName.includes("SHA512")) {
      console.warn(`Certificate uses ${signatureAlgorithmName}. SHA-256 or stronger is recommended.`);
    }

    return {
      thumbprint,
      serialNumber: cert.serialNumber,
      subject: this.formatDN(cert.subject),
      issuer: this.formatDN(cert.issuer),
      validFrom: cert.validity.notBefore,
      validTo: cert.validity.notAfter,
      keySize,
      signatureAlgorithm: signatureAlgorithmName,
    };
  }

  /**
   * Generate a new self-signed certificate for SP signing/encryption
   */
  generateSpCertificate(
    tenantName: string,
    keySize: number = 4096
  ): { certificate: string; privateKey: string; thumbprint: string; validTo: Date } {
    const keys = forge.pki.rsa.generateKeyPair(keySize);
    const cert = forge.pki.createCertificate();

    cert.publicKey = keys.publicKey;
    cert.serialNumber = crypto.randomBytes(16).toString("hex");
    cert.validity.notBefore = new Date();
    cert.validity.notAfter = new Date();
    cert.validity.notAfter.setFullYear(cert.validity.notAfter.getFullYear() + 2); // 2 years

    const attrs = [
      { name: "commonName", value: `OXIO SSO - ${tenantName}` },
      { name: "organizationName", value: "OXIO" },
      { shortName: "OU", value: "SSO Service" },
    ];

    cert.setSubject(attrs);
    cert.setIssuer(attrs);

    cert.setExtensions([
      { name: "basicConstraints", cA: false },
      { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
      { name: "extKeyUsage", serverAuth: false, clientAuth: false },
    ]);

    cert.sign(keys.privateKey, forge.md.sha256.create());

    const certPem = forge.pki.certificateToPem(cert);
    const keyPem = forge.pki.privateKeyToPem(keys.privateKey);

    // Calculate thumbprint
    const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
    const md = forge.md.sha256.create();
    md.update(der);
    const thumbprint = md.digest().toHex().toUpperCase();

    return {
      certificate: certPem,
      privateKey: keyPem,
      thumbprint,
      validTo: cert.validity.notAfter,
    };
  }

  /**
   * Parse IdP metadata XML and extract configuration
   */
  parseIdpMetadata(metadataXml: string): {
    entityId: string;
    ssoUrl: string;
    sloUrl?: string;
    signingCert: string;
    nameIdFormat?: string;
  } {
    try {
      const idp = samlify.IdentityProvider({
        metadata: metadataXml,
      });

      const entityDescriptor = idp.entityMeta;
      
      const ssoService = entityDescriptor.getSingleSignOnService("redirect") || entityDescriptor.getSingleSignOnService("post");
      const sloService = entityDescriptor.getSingleLogoutService("redirect") || entityDescriptor.getSingleLogoutService("post");
      
      return {
        entityId: entityDescriptor.getEntityID(),
        ssoUrl: typeof ssoService === 'string' ? ssoService : String(ssoService || ''),
        sloUrl: typeof sloService === 'string' ? sloService : (sloService ? String(sloService) : undefined),
        signingCert: entityDescriptor.getX509Certificate("signing") || "",
        nameIdFormat: entityDescriptor.getNameIDFormat()?.[0],
      };
    } catch (error: any) {
      throw new Error(`Failed to parse IdP metadata: ${error.message}`);
    }
  }

  // ============================================
  // Private Helper Methods
  // ============================================

  private async createServiceProvider(tenant: EnterpriseTenant) {
    const acsUrl = `${this.baseUrl}/api/sso/${tenant.metadataUrlSlug}/saml/acs`;
    const sloUrl = `${this.baseUrl}/api/sso/${tenant.metadataUrlSlug}/saml/slo`;
    const metadataUrl = `${this.baseUrl}/api/sso/${tenant.metadataUrlSlug}/saml/metadata`;

    const config: any = {
      entityID: tenant.spEntityId || `urn:oxio:sso:${tenant.metadataUrlSlug}`,
      assertionConsumerService: [
        {
          Binding: samlify.Constants.namespace.binding.post,
          Location: acsUrl,
        },
      ],
      singleLogoutService: [
        {
          Binding: samlify.Constants.namespace.binding.redirect,
          Location: sloUrl,
        },
      ],
      wantAssertionsSigned: tenant.requireSignedAssertions,
      authnRequestsSigned: true,
    };

    // Add signing certificate if available
    const signingCert = await getActiveTenantCertificate(tenant.id, "signing", "sp");
    if (signingCert) {
      config.privateKey = signingCert.privateKeyEncrypted; // Note: In production, decrypt this
      config.privateKeyPass = "";
      config.signingCert = signingCert.pemData;
    }

    // Add encryption certificate if required
    if (tenant.requireEncryptedAssertions) {
      const encCert = await getActiveTenantCertificate(tenant.id, "encryption", "sp");
      if (encCert) {
        config.encPrivateKey = encCert.privateKeyEncrypted;
        config.encPrivateKeyPass = "";
        config.encryptCert = encCert.pemData;
      }
    }

    return samlify.ServiceProvider(config);
  }

  private createIdentityProvider(tenant: EnterpriseTenant) {
    if (tenant.idpMetadataXml) {
      return samlify.IdentityProvider({
        metadata: tenant.idpMetadataXml,
      });
    }

    // Manual configuration
    const config: any = {
      entityID: tenant.idpEntityId,
      singleSignOnService: [
        {
          Binding: samlify.Constants.namespace.binding.redirect,
          Location: tenant.idpSsoUrl,
        },
      ],
    };

    if (tenant.idpSloUrl) {
      config.singleLogoutService = [
        {
          Binding: samlify.Constants.namespace.binding.redirect,
          Location: tenant.idpSloUrl,
        },
      ];
    }

    return samlify.IdentityProvider(config);
  }

  private async mapAttributes(
    tenantId: string,
    samlAttributes: Record<string, any>,
    nameId: string
  ): Promise<MappedUserAttributes> {
    const mappings = await getAttributeMappings(tenantId);
    const result: MappedUserAttributes = { email: "" };

    // First, try to get email from nameId if it looks like an email
    if (nameId && nameId.includes("@")) {
      result.email = nameId.toLowerCase();
    }

    // Apply configured mappings
    for (const mapping of mappings) {
      const externalValue = samlAttributes[mapping.externalAttribute];
      if (externalValue !== undefined) {
        let value = Array.isArray(externalValue) ? externalValue[0] : externalValue;

        // Apply transform
        value = this.applyTransform(value, mapping.transformStrategy, mapping.transformConfig);

        // Set the internal field
        if (mapping.internalField === "email" && value) {
          result.email = value.toLowerCase();
        } else if (value) {
          result[mapping.internalField] = value;
        }
      } else if (mapping.fallbackValue) {
        result[mapping.internalField] = mapping.fallbackValue;
      } else if (mapping.isRequired) {
        throw new Error(`Required attribute '${mapping.externalAttribute}' not found in SAML assertion`);
      }
    }

    // Build name from firstName and lastName if name not set
    if (!result.name && (result.firstName || result.lastName)) {
      result.name = [result.firstName, result.lastName].filter(Boolean).join(" ");
    }

    return result;
  }

  private applyTransform(
    value: string,
    strategy: string | null,
    config: any
  ): string {
    if (!value) return value;

    switch (strategy) {
      case "lowercase":
        return value.toLowerCase();
      case "uppercase":
        return value.toUpperCase();
      case "regex":
        if (config?.pattern && config?.replacement !== undefined) {
          // Admin-supplied regex. The shared helper performs the actual ReDoS
          // mitigation: it length-caps the pattern/value, runs the pattern
          // through `safe-regex` (which rejects nested unbounded quantifiers
          // and other catastrophic-backtracking constructs by inspecting the
          // regex AST), and wraps `RegExp` construction in try/catch so a
          // malformed pattern can never crash the SAML callback. On any
          // rejection the helper returns the unmodified value.
          return applyAdminRegexTransform(value, config.pattern, config.replacement);
        }
        return value;
      case "lookup":
        if (config?.table && config.table[value] !== undefined) {
          return config.table[value];
        }
        return config?.default || value;
      case "split":
        if (config?.delimiter && config?.index !== undefined) {
          const parts = value.split(config.delimiter);
          return parts[config.index] || value;
        }
        return value;
      default:
        return value;
    }
  }

  private getSignatureAlgorithmName(oid: string): string {
    const algorithms: Record<string, string> = {
      "1.2.840.113549.1.1.5": "SHA1withRSA",
      "1.2.840.113549.1.1.11": "SHA256withRSA",
      "1.2.840.113549.1.1.12": "SHA384withRSA",
      "1.2.840.113549.1.1.13": "SHA512withRSA",
      "1.2.840.10045.4.3.2": "SHA256withECDSA",
      "1.2.840.10045.4.3.3": "SHA384withECDSA",
      "1.2.840.10045.4.3.4": "SHA512withECDSA",
    };
    return algorithms[oid] || oid;
  }

  private formatDN(dn: any): string {
    const parts = [];
    for (const attr of dn.attributes) {
      parts.push(`${attr.shortName || attr.name}=${attr.value}`);
    }
    return parts.join(", ");
  }
}

export const samlService = new SAMLService();
