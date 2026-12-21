import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import * as ssoStorage from "./sso-storage";

const router = Router();

const scimUserSchema = z.object({
  schemas: z.array(z.string()).default(["urn:ietf:params:scim:schemas:core:2.0:User"]),
  userName: z.string().min(1),
  name: z.object({
    givenName: z.string().optional(),
    familyName: z.string().optional(),
    formatted: z.string().optional(),
  }).optional(),
  emails: z.array(z.object({
    value: z.string().email(),
    type: z.string().optional(),
    primary: z.boolean().optional(),
  })).optional(),
  displayName: z.string().optional(),
  active: z.boolean().default(true),
  externalId: z.string().optional(),
  groups: z.array(z.object({
    value: z.string(),
    display: z.string().optional(),
  })).optional(),
});

const scimPatchSchema = z.object({
  schemas: z.array(z.string()),
  Operations: z.array(z.object({
    op: z.enum(["add", "replace", "remove"]),
    path: z.string().optional(),
    value: z.any().optional(),
  })),
});

async function authenticateScimRequest(req: Request, res: Response, next: NextFunction) {
  const tenantSlug = req.params.tenantSlug;
  
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: "Missing or invalid authorization header",
      status: "401",
    });
  }

  const token = authHeader.substring(7);
  const tenant = await ssoStorage.getEnterpriseTenantBySlug(tenantSlug);
  
  if (!tenant) {
    return res.status(404).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: "Tenant not found",
      status: "404",
    });
  }

  if (!tenant.scimEnabled) {
    return res.status(403).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: "SCIM provisioning is not enabled for this tenant",
      status: "403",
    });
  }

  const isValid = await ssoStorage.verifyScimToken(tenant.id, token);
  if (!isValid) {
    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_auth_failure",
      eventCategory: "security",
      status: "failure",
      ipAddress: req.ip || req.socket.remoteAddress,
      userAgent: req.headers["user-agent"],
    });

    return res.status(401).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: "Invalid bearer token",
      status: "401",
    });
  }

  (req as any).tenant = tenant;
  next();
}

router.get("/api/scim/v2/:tenantSlug/ServiceProviderConfig", async (req: Request, res: Response) => {
  res.json({
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
    documentationUri: "https://docs.oxio.com/scim",
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false },
    sort: { supported: true },
    etag: { supported: false },
    authenticationSchemes: [
      {
        type: "oauthbearertoken",
        name: "OAuth Bearer Token",
        description: "Authentication using bearer tokens",
        specUri: "https://tools.ietf.org/html/rfc6750",
        primary: true,
      },
    ],
  });
});

router.get("/api/scim/v2/:tenantSlug/ResourceTypes", async (req: Request, res: Response) => {
  res.json({
    schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
    totalResults: 2,
    Resources: [
      {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
        id: "User",
        name: "User",
        endpoint: "/Users",
        schema: "urn:ietf:params:scim:schemas:core:2.0:User",
      },
      {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
        id: "Group",
        name: "Group",
        endpoint: "/Groups",
        schema: "urn:ietf:params:scim:schemas:core:2.0:Group",
      },
    ],
  });
});

router.get("/api/scim/v2/:tenantSlug/Schemas", async (req: Request, res: Response) => {
  res.json({
    schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
    totalResults: 2,
    Resources: [
      {
        id: "urn:ietf:params:scim:schemas:core:2.0:User",
        name: "User",
        description: "User Account",
        attributes: [
          { name: "userName", type: "string", required: true, mutability: "readWrite" },
          { name: "name", type: "complex", required: false, mutability: "readWrite" },
          { name: "displayName", type: "string", required: false, mutability: "readWrite" },
          { name: "emails", type: "complex", required: false, multiValued: true, mutability: "readWrite" },
          { name: "active", type: "boolean", required: false, mutability: "readWrite" },
        ],
      },
      {
        id: "urn:ietf:params:scim:schemas:core:2.0:Group",
        name: "Group",
        description: "Group",
        attributes: [
          { name: "displayName", type: "string", required: true, mutability: "readWrite" },
          { name: "members", type: "complex", required: false, multiValued: true, mutability: "readWrite" },
        ],
      },
    ],
  });
});

router.get("/api/scim/v2/:tenantSlug/Users", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;
    const { filter, startIndex = "1", count = "100" } = req.query;

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_list_users",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { filter, startIndex, count },
    });

    res.json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
      totalResults: 0,
      startIndex: parseInt(startIndex as string),
      itemsPerPage: parseInt(count as string),
      Resources: [],
    });
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.get("/api/scim/v2/:tenantSlug/Users/:userId", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_get_user",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { userId: req.params.userId },
    });

    res.status(404).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: "User not found",
      status: "404",
    });
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.post("/api/scim/v2/:tenantSlug/Users", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;
    const userData = scimUserSchema.parse(req.body);

    const email = userData.emails?.find(e => e.primary)?.value || userData.emails?.[0]?.value || userData.userName;
    const displayName = userData.displayName || userData.name?.formatted ||
      [userData.name?.givenName, userData.name?.familyName].filter(Boolean).join(" ");

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_create_user",
      eventCategory: "provisioning",
      status: "success",
      actorEmail: email,
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: {
        userName: userData.userName,
        email,
        externalId: userData.externalId,
      },
    });

    const userId = `user-${Date.now()}`;
    const scimUser = {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      id: userId,
      externalId: userData.externalId,
      userName: userData.userName,
      name: userData.name,
      displayName,
      emails: userData.emails,
      active: userData.active,
      meta: {
        resourceType: "User",
        created: new Date().toISOString(),
        lastModified: new Date().toISOString(),
        location: `${req.protocol}://${req.get("host")}/api/scim/v2/${tenant.metadataUrlSlug}/Users/${userId}`,
      },
    };

    res.status(201).json(scimUser);
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
        detail: "Invalid request body",
        status: "400",
      });
    }
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.put("/api/scim/v2/:tenantSlug/Users/:userId", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;
    const userData = scimUserSchema.parse(req.body);

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_update_user",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { userId: req.params.userId },
    });

    res.json({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      id: req.params.userId,
      userName: userData.userName,
      name: userData.name,
      displayName: userData.displayName,
      emails: userData.emails,
      active: userData.active,
      meta: {
        resourceType: "User",
        lastModified: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.patch("/api/scim/v2/:tenantSlug/Users/:userId", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;
    const patchData = scimPatchSchema.parse(req.body);

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_patch_user",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { userId: req.params.userId, operations: patchData.Operations.length },
    });

    const isDeactivation = patchData.Operations.some(
      op => op.path === "active" && op.value === false
    );

    if (isDeactivation) {
      await ssoStorage.logSsoEvent({
        tenantId: tenant.id,
        eventType: "scim_deactivate_user",
        eventCategory: "provisioning",
        status: "success",
        ipAddress: req.ip || req.socket.remoteAddress,
        metadata: { userId: req.params.userId },
      });
    }

    res.json({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      id: req.params.userId,
      meta: {
        resourceType: "User",
        lastModified: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.delete("/api/scim/v2/:tenantSlug/Users/:userId", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_delete_user",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { userId: req.params.userId },
    });

    res.status(204).send();
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.get("/api/scim/v2/:tenantSlug/Groups", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_list_groups",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
    });

    res.json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
      totalResults: 0,
      startIndex: 1,
      itemsPerPage: 100,
      Resources: [],
    });
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.post("/api/scim/v2/:tenantSlug/Groups", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;
    const { displayName, members = [] } = req.body;

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_create_group",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { displayName, memberCount: members.length },
    });

    const groupId = `group-${Date.now()}`;
    res.status(201).json({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
      id: groupId,
      displayName,
      members,
      meta: {
        resourceType: "Group",
        created: new Date().toISOString(),
        lastModified: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.patch("/api/scim/v2/:tenantSlug/Groups/:groupId", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;
    const patchData = scimPatchSchema.parse(req.body);

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_patch_group",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { groupId: req.params.groupId, operations: patchData.Operations.length },
    });

    res.json({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
      id: req.params.groupId,
      meta: {
        resourceType: "Group",
        lastModified: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

router.delete("/api/scim/v2/:tenantSlug/Groups/:groupId", authenticateScimRequest, async (req: Request, res: Response) => {
  try {
    const tenant = (req as any).tenant;

    await ssoStorage.logSsoEvent({
      tenantId: tenant.id,
      eventType: "scim_delete_group",
      eventCategory: "provisioning",
      status: "success",
      ipAddress: req.ip || req.socket.remoteAddress,
      metadata: { groupId: req.params.groupId },
    });

    res.status(204).send();
  } catch (error: any) {
    res.status(500).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: "500",
    });
  }
});

export { router as scimRoutes };
