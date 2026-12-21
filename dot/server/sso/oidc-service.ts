import * as client from "openid-client";
import crypto from "crypto";
import { applyAdminRegexTransform } from "./safe-transform";
import { EnterpriseTenant } from "@shared/schema";
import {
  getEnterpriseTenantBySlug,
  logSsoEvent,
  getAttributeMappings,
} from "./sso-storage";

interface MappedUserAttributes {
  email: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  role?: string;
  [key: string]: string | undefined;
}

interface OIDCLoginResult {
  user: MappedUserAttributes;
  accessToken: string;
  idToken: string;
  refreshToken?: string;
  expiresAt?: Date;
}

interface OIDCSessionState {
  state: string;
  codeVerifier: string;
  nonce: string;
}

// Cache for OIDC configurations to avoid repeated discovery
const configCache = new Map<string, { config: client.Configuration; expiresAt: number }>();
const CONFIG_CACHE_TTL = 3600000; // 1 hour

export class OIDCService {
  private baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || process.env.BASE_URL || "https://localhost:5000";
  }

  /**
   * Generate authorization URL for OIDC login
   */
  async createLoginRequest(
    tenantSlug: string,
    existingState?: string
  ): Promise<{ authorizationUrl: string; sessionState: OIDCSessionState }> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant || tenant.protocol !== "OIDC") {
      throw new Error("Tenant not found or not configured for OIDC");
    }

    if (!tenant.oidcIssuerUrl || !tenant.oidcClientId) {
      throw new Error("OIDC configuration incomplete: missing issuer URL or client ID");
    }

    const config = await this.getConfiguration(tenant);
    const redirectUri = `${this.baseUrl}/api/sso/${tenant.metadataUrlSlug}/oidc/callback`;

    // Generate PKCE and state
    const codeVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    const state = existingState || client.randomState();
    const nonce = client.randomNonce();

    // Build authorization URL
    const parameters: Record<string, string> = {
      redirect_uri: redirectUri,
      scope: "openid email profile",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      nonce,
    };

    const authorizationUrl = client.buildAuthorizationUrl(config, parameters);

    // Log the login attempt
    await logSsoEvent({
      tenantId: tenant.id,
      eventType: "login_attempt",
      eventCategory: "authentication",
      status: "success",
      metadata: { state },
    });

    return {
      authorizationUrl: authorizationUrl.href,
      sessionState: { state, codeVerifier, nonce },
    };
  }

  /**
   * Process OIDC callback and exchange code for tokens
   */
  async processCallback(
    tenantSlug: string,
    callbackUrl: string,
    sessionState: OIDCSessionState,
    ipAddress?: string,
    userAgent?: string
  ): Promise<OIDCLoginResult> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant || tenant.protocol !== "OIDC") {
      throw new Error("Tenant not found or not configured for OIDC");
    }

    const config = await this.getConfiguration(tenant);
    const redirectUri = `${this.baseUrl}/api/sso/${tenant.metadataUrlSlug}/oidc/callback`;

    try {
      // Parse the callback URL
      const currentUrl = new URL(callbackUrl);
      
      // Exchange code for tokens
      const tokens = await client.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: sessionState.codeVerifier,
        expectedNonce: sessionState.nonce,
        expectedState: sessionState.state,
      });

      const accessToken = tokens.access_token;
      if (!accessToken) {
        throw new Error("No access token received");
      }

      // Get user info
      const userInfo = await client.fetchUserInfo(config, accessToken, tokens.claims()?.sub || "");

      // Combine claims from ID token and userinfo
      const allClaims = {
        ...tokens.claims(),
        ...userInfo,
      };

      // Map attributes
      const mappedUser = await this.mapAttributes(tenant.id, allClaims);

      if (!mappedUser.email) {
        await logSsoEvent({
          tenantId: tenant.id,
          eventType: "login_failure",
          eventCategory: "authentication",
          status: "failure",
          errorCode: "MISSING_EMAIL",
          errorMessage: "Email not found in OIDC claims",
          ipAddress,
          userAgent,
        });
        throw new Error("Email not found in OIDC claims");
      }

      // Log successful login
      await logSsoEvent({
        tenantId: tenant.id,
        eventType: "login_success",
        eventCategory: "authentication",
        status: "success",
        externalSubjectId: tokens.claims()?.sub,
        actorEmail: mappedUser.email,
        ipAddress,
        userAgent,
        metadata: { claims: tokens.claims() },
      });

      return {
        user: mappedUser,
        accessToken,
        idToken: tokens.id_token || "",
        refreshToken: tokens.refresh_token,
        expiresAt: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : undefined,
      };
    } catch (error: any) {
      await logSsoEvent({
        tenantId: tenant.id,
        eventType: "login_failure",
        eventCategory: "authentication",
        status: "failure",
        errorCode: error.code || "OIDC_ERROR",
        errorMessage: error.message,
        ipAddress,
        userAgent,
      });
      throw error;
    }
  }

  /**
   * Create logout URL for OIDC RP-Initiated Logout
   */
  async createLogoutRequest(
    tenantSlug: string,
    idToken: string,
    postLogoutRedirectUri?: string
  ): Promise<string | null> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant || tenant.protocol !== "OIDC") {
      throw new Error("Tenant not found or not configured for OIDC");
    }

    const config = await this.getConfiguration(tenant);

    try {
      const endSessionUrl = client.buildEndSessionUrl(config, {
        id_token_hint: idToken,
        post_logout_redirect_uri: postLogoutRedirectUri || `${this.baseUrl}/login`,
      });

      await logSsoEvent({
        tenantId: tenant.id,
        eventType: "logout",
        eventCategory: "authentication",
        status: "success",
      });

      return endSessionUrl.href;
    } catch (error) {
      // Not all IdPs support RP-initiated logout
      return null;
    }
  }

  /**
   * Refresh tokens using refresh token
   */
  async refreshTokens(
    tenantSlug: string,
    refreshToken: string
  ): Promise<{ accessToken: string; idToken?: string; refreshToken?: string; expiresAt?: Date }> {
    const tenant = await getEnterpriseTenantBySlug(tenantSlug);
    if (!tenant || tenant.protocol !== "OIDC") {
      throw new Error("Tenant not found or not configured for OIDC");
    }

    const config = await this.getConfiguration(tenant);
    const tokens = await client.refreshTokenGrant(config, refreshToken);

    return {
      accessToken: tokens.access_token,
      idToken: tokens.id_token,
      refreshToken: tokens.refresh_token,
      expiresAt: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : undefined,
    };
  }

  /**
   * Discover OIDC configuration from issuer URL
   */
  async discoverOidcConfig(issuerUrl: string): Promise<{
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    userinfoEndpoint: string;
    jwksUri: string;
    endSessionEndpoint?: string;
    supportedScopes: string[];
  }> {
    const serverUrl = new URL(issuerUrl);
    const config = await client.discovery(serverUrl, "dummy", "dummy");
    
    const serverMetadata = config.serverMetadata();
    
    return {
      issuer: serverMetadata.issuer as string,
      authorizationEndpoint: serverMetadata.authorization_endpoint as string,
      tokenEndpoint: serverMetadata.token_endpoint as string,
      userinfoEndpoint: serverMetadata.userinfo_endpoint as string || "",
      jwksUri: serverMetadata.jwks_uri as string,
      endSessionEndpoint: serverMetadata.end_session_endpoint as string | undefined,
      supportedScopes: (serverMetadata.scopes_supported as string[]) || ["openid", "email", "profile"],
    };
  }

  // ============================================
  // Private Helper Methods
  // ============================================

  private async getConfiguration(tenant: EnterpriseTenant): Promise<client.Configuration> {
    if (!tenant.oidcIssuerUrl || !tenant.oidcClientId) {
      throw new Error("OIDC configuration incomplete");
    }

    const cacheKey = `${tenant.id}:${tenant.oidcIssuerUrl}`;
    const cached = configCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.config;
    }

    const serverUrl = new URL(tenant.oidcIssuerUrl);
    
    // Decrypt client secret if present
    const clientSecret = tenant.oidcClientSecretEncrypted || undefined; // Note: In production, decrypt this

    const config = await client.discovery(
      serverUrl,
      tenant.oidcClientId,
      clientSecret
    );

    configCache.set(cacheKey, {
      config,
      expiresAt: Date.now() + CONFIG_CACHE_TTL,
    });

    return config;
  }

  private async mapAttributes(
    tenantId: string,
    claims: Record<string, any>
  ): Promise<MappedUserAttributes> {
    const mappings = await getAttributeMappings(tenantId);
    const result: MappedUserAttributes = { email: "" };

    // Standard OIDC claim mapping
    if (claims.email) {
      result.email = String(claims.email).toLowerCase();
    }
    if (claims.name) {
      result.name = String(claims.name);
    }
    if (claims.given_name) {
      result.firstName = String(claims.given_name);
    }
    if (claims.family_name) {
      result.lastName = String(claims.family_name);
    }

    // Apply custom mappings
    for (const mapping of mappings) {
      const externalValue = claims[mapping.externalAttribute];
      if (externalValue !== undefined) {
        let value = Array.isArray(externalValue) ? externalValue[0] : String(externalValue);

        // Apply transform
        value = this.applyTransform(value, mapping.transformStrategy, mapping.transformConfig);

        if (mapping.internalField === "email" && value) {
          result.email = value.toLowerCase();
        } else if (value) {
          result[mapping.internalField] = value;
        }
      } else if (mapping.fallbackValue) {
        result[mapping.internalField] = mapping.fallbackValue;
      } else if (mapping.isRequired) {
        throw new Error(`Required claim '${mapping.externalAttribute}' not found`);
      }
    }

    // Build name from parts if not set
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
          // malformed pattern can never crash the SSO callback. On any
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
}

export const oidcService = new OIDCService();
