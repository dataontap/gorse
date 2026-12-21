# DOTM Enterprise SSO Service

## Overview

The DOTM Identity Federation Gateway enables enterprise customers to integrate their existing Identity Providers (IdPs) with the DOTM platform. This service provides secure, standards-based authentication and authorization for enterprise users accessing DOTM connectivity, intelligence, and payment services.

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    ENTERPRISE CUSTOMERS (Northbound)                    │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐                │
│  │  Okta    │  │ Azure AD │  │  Google  │  │  Custom  │                │
│  │   IdP    │  │ /Entra   │  │Workspace │  │  SAML    │                │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘                │
└───────┼─────────────┼─────────────┼─────────────┼───────────────────────┘
        │             │             │             │
        └─────────────┴─────────────┴─────────────┘
                            │
                   ┌────────▼────────┐
                   │  DOTM Identity  │
                   │  Federation     │
                   │  Gateway        │
                   └────────┬────────┘
                            │
        ┌───────────────────┼───────────────────┐
        ▼                   ▼                   ▼
┌─────────────┐    ┌─────────────┐    ┌─────────────┐
│  Identity   │    │   Role      │    │  Audit &    │
│  Mapping    │    │  Engine     │    │  Compliance │
│  Service    │    │ Basic/Adv   │    │  Logging    │
└──────┬──────┘    └──────┬──────┘    └─────────────┘
       │                  │
       ▼                  ▼
┌──────────────────────────────────────────────────┐
│              DOTM CORE SERVICES                  │
│  Auth  │  Intelligence  │  Connectivity  │  Payments  │
└──────────────────────────────────────────────────┘
```

## Supported Protocols

| Protocol | Version | Use Case | Status |
|----------|---------|----------|--------|
| SAML 2.0 | 2.0 | Enterprise SSO (Redirect/POST bindings) | Supported |
| OpenID Connect | 1.0 | Modern OAuth2-based SSO | Supported |
| SCIM | 2.0 | User provisioning & lifecycle | Supported |
| OAuth 2.0 | 2.0 | Service-to-service authentication | Supported |

## Service Roles

DOTM supports two administrative roles for enterprise users:

| Role | Customer Data Access | Payment Methods | Capabilities |
|------|---------------------|-----------------|--------------|
| **Basic** | View only (non-PII) | Read-only | View service status, usage reports, non-sensitive data |
| **Advanced** | Full PII access | Edit/manage | Access private customer information, manage payment methods, administrative functions |

### Role Mapping

Enterprise IdPs can map their internal roles/groups to DOTM roles using attribute assertions:

```yaml
SAML Attribute Mapping:
  dotm_role: "Basic" | "Advanced"
  
OIDC Claim Mapping:
  dotm_role: "Basic" | "Advanced"
```

---

## Northbound Integration Guide

This section provides instructions for enterprise IT teams to configure their Identity Provider to federate with DOTM.

### Prerequisites

- Active DOTM Enterprise account
- Administrative access to your organization's IdP
- Corporate domain verified with DOTM

### DOTM Service Provider Metadata

Use these values when configuring your IdP:

```yaml
Service Provider (SP) Details:
  Entity ID: https://gorse.dotmobile.app/federation/{tenant_id}/metadata
  ACS URL (SAML): https://gorse.dotmobile.app/federation/{tenant_id}/callback
  SLO URL: https://gorse.dotmobile.app/federation/{tenant_id}/logout
  
OIDC Configuration:
  Redirect URI: https://gorse.dotmobile.app/federation/{tenant_id}/callback
  Post-Logout URI: https://gorse.dotmobile.app/federation/{tenant_id}/logout

Name ID Format: urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress
Signature Algorithm: RSA-SHA256
```

### Required Attributes

| Attribute | Required | Description |
|-----------|----------|-------------|
| `email` | Yes | User's corporate email address |
| `name` / `displayName` | No | User's display name |
| `dotm_role` | No | DOTM role assignment (Basic/Advanced) |
| `department` | No | For audit logging |
| `employee_id` | No | External reference ID |

---

## IdP Configuration Playbooks

### Okta Configuration

1. **Create SAML Application**
   - Admin Console → Applications → Create App Integration
   - Select "SAML 2.0"
   
2. **Configure SAML Settings**
   ```
   Single sign-on URL: https://gorse.dotmobile.app/federation/{tenant_id}/callback
   Audience URI (SP Entity ID): https://gorse.dotmobile.app/federation/{tenant_id}/metadata
   Name ID format: EmailAddress
   Application username: Email
   ```

3. **Attribute Statements**
   ```
   email     → user.email
   name      → user.displayName
   dotm_role → appuser.dotm_role (custom attribute)
   ```

4. **Group Assignment**
   - Assign users/groups that need DOTM access
   - Map groups to Basic/Advanced roles

5. **Export Metadata**
   - Download IdP metadata XML
   - Provide to DOTM during tenant onboarding

### Azure AD / Entra ID Configuration

1. **Register Enterprise Application**
   - Azure Portal → Enterprise Applications → New Application
   - Create your own application (Non-gallery)

2. **Configure Single Sign-On**
   - Select SAML
   - Basic SAML Configuration:
     ```
     Identifier (Entity ID): https://gorse.dotmobile.app/federation/{tenant_id}/metadata
     Reply URL (ACS): https://gorse.dotmobile.app/federation/{tenant_id}/callback
     Sign on URL: https://gorse.dotmobile.app/federation/{tenant_id}/sso
     Logout URL: https://gorse.dotmobile.app/federation/{tenant_id}/logout
     ```

3. **Attributes & Claims**
   ```
   Unique User Identifier (Name ID): user.mail
   email: user.mail
   name: user.displayname
   dotm_role: user.assignedroles (or custom claim)
   ```

4. **Certificate**
   - Download Federation Metadata XML
   - Or download Base64 certificate for manual configuration

5. **User Assignment**
   - Assign security groups
   - Configure role assignments

### Google Workspace Configuration

1. **Add Custom SAML App**
   - Admin Console → Apps → Web and mobile apps
   - Add App → Add custom SAML app

2. **Google IdP Information**
   - Download IdP metadata (or note SSO URL, Entity ID, Certificate)

3. **Service Provider Details**
   ```
   ACS URL: https://gorse.dotmobile.app/federation/{tenant_id}/callback
   Entity ID: https://gorse.dotmobile.app/federation/{tenant_id}/metadata
   Start URL: https://gorse.dotmobile.app/federation/{tenant_id}/sso
   Name ID format: EMAIL
   Name ID: Basic Information > Primary email
   ```

4. **Attribute Mapping**
   ```
   email       → Primary email
   name        → Full name
   department  → Department
   ```

5. **User Access**
   - Enable for specific organizational units
   - Or enable for entire organization

### Generic SAML 2.0 IdP

For other SAML-compliant identity providers:

1. **Required SP Configuration**
   ```xml
   <EntityDescriptor entityID="https://gorse.dotmobile.app/federation/{tenant_id}/metadata">
     <SPSSODescriptor>
       <AssertionConsumerService 
         Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
         Location="https://gorse.dotmobile.app/federation/{tenant_id}/callback"/>
       <SingleLogoutService
         Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"
         Location="https://gorse.dotmobile.app/federation/{tenant_id}/logout"/>
     </SPSSODescriptor>
   </EntityDescriptor>
   ```

2. **SAML Assertion Requirements**
   - Signed assertions (RSA-SHA256)
   - NameID format: emailAddress
   - Include email attribute

---

## OIDC Configuration

For OpenID Connect integration:

### Client Registration

```json
{
  "client_id": "provided_by_dotm",
  "redirect_uris": ["https://gorse.dotmobile.app/federation/{tenant_id}/callback"],
  "post_logout_redirect_uris": ["https://gorse.dotmobile.app/federation/{tenant_id}/logout"],
  "response_types": ["code"],
  "grant_types": ["authorization_code"],
  "token_endpoint_auth_method": "client_secret_post"
}
```

### Required Scopes

```
openid profile email
```

### ID Token Claims

```json
{
  "sub": "unique_user_id",
  "email": "user@enterprise.com",
  "name": "User Name",
  "dotm_role": "Basic"
}
```

---

## SCIM Provisioning

DOTM supports SCIM 2.0 for automated user provisioning:

### Endpoints

```
Base URL: https://gorse.dotmobile.app/scim/v2/{tenant_id}

Users:
  GET    /Users              - List users
  GET    /Users/{id}         - Get user
  POST   /Users              - Create user
  PUT    /Users/{id}         - Replace user
  PATCH  /Users/{id}         - Update user
  DELETE /Users/{id}         - Deactivate user

Groups:
  GET    /Groups             - List groups
  GET    /Groups/{id}        - Get group
  POST   /Groups             - Create group
  PUT    /Groups/{id}        - Replace group
  PATCH  /Groups/{id}        - Update group
  DELETE /Groups/{id}        - Delete group
```

### Authentication

```
Authorization: Bearer {scim_api_token}
```

### User Schema

```json
{
  "schemas": ["urn:ietf:params:scim:schemas:core:2.0:User"],
  "userName": "user@enterprise.com",
  "name": {
    "givenName": "John",
    "familyName": "Doe"
  },
  "emails": [
    {
      "value": "user@enterprise.com",
      "primary": true
    }
  ],
  "active": true,
  "externalId": "employee-12345",
  "urn:dotm:scim:schemas:1.0:User": {
    "role": "Basic"
  }
}
```

---

## Security Requirements

### Certificate Requirements

- RSA 2048-bit minimum (4096-bit recommended)
- SHA-256 signature algorithm
- Valid X.509 certificate chain

### Network Security

- TLS 1.2 or higher required
- IP allowlisting available upon request
- All federation traffic encrypted in transit

### Session Management

- Session timeout: 8 hours (configurable)
- Idle timeout: 30 minutes (configurable)
- Single logout (SLO) supported

---

## Audit & Compliance

All federation events are logged for compliance:

| Event Type | Data Captured |
|------------|---------------|
| SSO Login | Timestamp, user email, IdP, IP address, success/failure |
| SSO Logout | Timestamp, user email, session duration |
| Role Change | Timestamp, user, old role, new role, admin |
| Provisioning | SCIM operation, user, source system |

### Audit Log Access

Enterprise administrators can access audit logs via:
- DOTM Admin Portal
- API endpoint: `GET /api/federation/{tenant_id}/audit-logs`

---

## Onboarding Checklist

### Enterprise IT Team

- [ ] Verify corporate domain with DOTM
- [ ] Choose authentication protocol (SAML 2.0 or OIDC)
- [ ] Configure IdP application following playbook
- [ ] Export IdP metadata/configuration
- [ ] Define role mapping (Basic/Advanced)
- [ ] Test SSO flow with pilot users
- [ ] Configure SCIM provisioning (optional)
- [ ] Enable for production users

### DOTM Setup

- [ ] Create enterprise tenant
- [ ] Import IdP metadata/configuration
- [ ] Configure attribute mappings
- [ ] Generate SCIM API token (if needed)
- [ ] Verify SSO flow
- [ ] Enable audit logging
- [ ] Production go-live

---

## API Reference

### Tenant Endpoints

```
GET  /federation/{tenant_id}/metadata     - SP metadata (SAML)
GET  /federation/{tenant_id}/.well-known/openid-configuration  - OIDC discovery
GET  /federation/{tenant_id}/sso          - Initiate SSO
POST /federation/{tenant_id}/callback     - SSO callback (SAML/OIDC)
GET  /federation/{tenant_id}/logout       - Single logout
```

### Management API

```
GET    /api/federation/tenants            - List tenants (admin)
POST   /api/federation/tenants            - Create tenant
GET    /api/federation/tenants/{id}       - Get tenant config
PUT    /api/federation/tenants/{id}       - Update tenant
DELETE /api/federation/tenants/{id}       - Delete tenant
```

---

## Support

For integration assistance:
- Technical Documentation: https://gorse.dotmobile.app/docs/sso
- Support Email: enterprise@dotmobile.app
- API Status: https://status.dotmobile.app
