export interface CrmRoleScopeUpdate {
  effectiveRole: string;
  organizationId: string | null;
  shouldWriteOrganization: boolean;
  error: string | null;
}

export function resolveCrmRoleScopeUpdate(params: {
  currentRole: string;
  currentOrganizationId: string | null | undefined;
  requestedRole: string | undefined;
  organizationProvided: boolean;
  requestedOrganizationId: string | null | undefined;
}): CrmRoleScopeUpdate {
  const effectiveRole = params.requestedRole ?? params.currentRole;
  if (effectiveRole !== "agent") {
    if (params.organizationProvided) {
      return {
        effectiveRole,
        organizationId: null,
        shouldWriteOrganization: false,
        error:
          "Organization scope can only be assigned to an Agent through this route",
      };
    }
    return {
      effectiveRole,
      organizationId: null,
      shouldWriteOrganization: params.requestedRole !== undefined,
      error: null,
    };
  }

  if (
    params.currentRole !== "agent" &&
    params.requestedRole === "agent" &&
    !params.organizationProvided
  ) {
    return {
      effectiveRole,
      organizationId: null,
      shouldWriteOrganization: false,
      error:
        "An administrator-controlled organization is required for the Agent role",
    };
  }

  const organizationId = params.organizationProvided
    ? params.requestedOrganizationId ?? null
    : params.currentRole === "agent"
      ? params.currentOrganizationId ?? null
      : null;
  if (!organizationId) {
    return {
      effectiveRole,
      organizationId: null,
      shouldWriteOrganization: false,
      error:
        "An administrator-controlled organization is required for the Agent role",
    };
  }
  return {
    effectiveRole,
    organizationId,
    shouldWriteOrganization:
      params.organizationProvided || params.requestedRole !== undefined,
    error: null,
  };
}