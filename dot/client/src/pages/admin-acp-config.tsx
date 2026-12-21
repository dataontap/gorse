import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Link } from "wouter";
import { ArrowLeft, Key, Plus, Copy, Trash2, RefreshCw, Bot, ExternalLink, Shield, CheckCircle2, AlertTriangle, Ban, Download, Eye, PackageSearch, CreditCard, Sparkles, Radio } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface AcpApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  permissions: string[];
  rateLimit: number;
  isActive: boolean;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  activationPermission?: boolean;
  activationPermissionGranted?: boolean;
  invitationPermission?: boolean;
  invitationPermissionGranted?: boolean;
}

interface AcpApiKeyDetails extends AcpApiKey {
  maskedKey: string;
  invitationGranted: boolean;
  activationGranted: boolean;
  openApiUrl: string;
  setupGuide: string;
}

interface McpStatus {
  configured?: boolean;
  endpoint?: string;
  protectedResourceMetadata?: string;
  authorizationServerMetadata?: string;
  protected_resource_metadata?: string;
  authorization_server_metadata?: string;
}
interface McpClient {
  id: string;
  name: string;
  clientId: string;
  client_id?: string;
  redirectUris?: string[];
  redirect_uris?: string[];
  scopes: string[];
  isActive?: boolean;
  is_active?: number | boolean;
  active?: boolean;
  acpApiKeyId?: string;
  acp_api_key_id?: string;
  acp_key_id?: string;
  acpKeyName?: string;
  acp_key_name?: string;
  acpKeyPrefix?: string;
  acp_key_prefix?: string;
  activeTokenCount?: number;
  active_token_count?: number;
  createdAt?: string;
  created_at?: string;
  confidential?: boolean;
}
interface McpAudit { tool?: string; toolName?: string; clientId?: string; client_id?: string; outcome?: string; statusCode?: number; status_code?: number; latencyMs?: number; latency_ms?: number; createdAt?: string; created_at?: string; }

const MCP_SCOPE_OPTIONS = [
  "profile:read",
  "invite:create",
  "line:activate",
  "esim:deliver",
  "esim:status",
] as const;

interface AcpActivationPolicy {
  enabled: boolean;
  environment: "staging" | "production";
  organizationId: string | null;
  brandId: string | null;
  allowedProfileIds: string[];
  perKeyHourlyCap: number;
  perKeyDailyCap: number;
  productionApproved: boolean;
}
type AcpActivationPolicyRequest = Omit<AcpActivationPolicy, "productionApproved">;
type AcpActivationPolicyPayload = Omit<AcpActivationPolicyRequest, "environment">;

interface AcpActivationPoliciesResponse {
  policies: AcpActivationPolicy[];
}

interface AcpActivationAuditEvent {
  id: string;
  createdAt: string;
  keyPrefix?: string;
  redactedKey?: string;
  redactedProfileId?: string;
  outcome: string;
  latencyMs?: number;
}

interface AcpActivationAudit {
  items: AcpActivationAuditEvent[];
}

interface AcpActivationStats {
  outcomes: Array<{ outcome: string; count: number; averageLatencyMs: number }>;
}

interface AcpInvitationPolicy {
  enabled: boolean;
  environment: "staging" | "production";
  organizationId: string | null;
  brandId: string | null;
  expiresInHours: number;
  perKeyHourlyCap: number;
  perKeyDailyCap: number;
}

interface AcpInvitationPoliciesResponse {
  policies: AcpInvitationPolicy[];
}

interface AcpInvitationAuditEvent {
  id?: string;
  createdAt: string;
  environment?: string;
  keyPrefix?: string;
  redactedKey?: string;
  outcome: string;
  deliveryState?: string;
  organizationScoped?: boolean;
  brandScoped?: boolean;
  latencyMs?: number;
}

interface AcpInvitationAudit {
  items: AcpInvitationAuditEvent[];
}

interface AcpInvitationStats {
  outcomes: Array<{ outcome: string; count: number; averageLatencyMs?: number }>;
}

interface AcpPreviewResult {
  mode: "safe_preview";
  overall: "success" | "failure";
  safeguards: {
    paymentProviderContacted: false;
    paymentMethodCharged: false;
    credentialsIncluded: false;
    productionProvisioningAttempted: false;
  };
  steps: Array<{
    id: string;
    label: string;
    status: "success" | "failure" | "blocked";
    detail: string;
  }>;
  summary: string;
}

interface AcpReadiness {
  catalog: { ready: boolean; activeProductCount: number };
  payment: { ready: boolean; provider: string | null };
  checkoutPolicy: { ready: boolean; environment: "staging" | "production" };
  fulfillment: {
    ready: boolean;
    environment: "staging" | "production";
    credentialsConfigured: boolean;
    brandConfigured: boolean;
  };
}

const defaultActivationPolicy: AcpActivationPolicy = {
  enabled: false,
  environment: "staging",
  organizationId: null,
  brandId: null,
  allowedProfileIds: [],
  perKeyHourlyCap: 0,
  perKeyDailyCap: 0,
  productionApproved: false,
};

const defaultInvitationPolicy: AcpInvitationPolicy = {
  enabled: false,
  environment: "staging",
  organizationId: null,
  brandId: null,
  expiresInHours: 24,
  perKeyHourlyCap: 0,
  perKeyDailyCap: 0,
};

const keyHasActivationPermission = (key: AcpApiKey) =>
  key.activationPermissionGranted ?? key.activationPermission ?? key.permissions.includes("line:activate");
const keyHasInvitationPermission = (key: AcpApiKey) =>
  key.invitationPermissionGranted ?? key.invitationPermission ?? key.permissions.includes("invite:create");
const keyHasProfileDiscoveryPermission = (key: AcpApiKey) => key.permissions.includes("profile:read");

export default function AdminAcpConfig() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [setupPackage, setSetupPackage] = useState<string | null>(null);
  const [schemaStatus, setSchemaStatus] = useState<"idle" | "checking" | "ready" | "error">("idle");
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [keyToDelete, setKeyToDelete] = useState<AcpApiKey | null>(null);
  const [detailsKeyId, setDetailsKeyId] = useState<string | null>(null);
  const [activationPolicy, setActivationPolicy] = useState<AcpActivationPolicy>(defaultActivationPolicy);
  const [profileIdsInput, setProfileIdsInput] = useState("");
  const [productionConfirmation, setProductionConfirmation] = useState("");
  const [auditWindow, setAuditWindow] = useState("24h");
  const [auditOutcome, setAuditOutcome] = useState("all");
  const [invitationPolicy, setInvitationPolicy] = useState<AcpInvitationPolicy>(defaultInvitationPolicy);
  const [invitationAuditWindow, setInvitationAuditWindow] = useState("24h");
  const [previewKeyId, setPreviewKeyId] = useState("");
  const [previewResult, setPreviewResult] = useState<AcpPreviewResult | null>(null);
  const updateActivationPolicy = (update: (policy: AcpActivationPolicy) => AcpActivationPolicy) => {
    setActivationPolicy(update);
    setProductionConfirmation("");
  };

  // Generated secrets intentionally live only in React memory. Closing this
  // dialog, navigating away, or refreshing the page clears both the key and
  // the setup package that contains it.
  const clearGeneratedKey = () => {
    setGeneratedKey(null);
    setSetupPackage(null);
    setSchemaStatus("idle");
    setSchemaError(null);
    setNewKeyName("");
  };

  const handleCreateDialogChange = (open: boolean) => {
    setCreateDialogOpen(open);
    if (!open) clearGeneratedKey();
  };

  const openApiSchemaUrl =
    typeof window === "undefined"
      ? "/api/acp/openapi.json"
      : `${window.location.origin.replace(/^http:\/\//, "https://")}/api/acp/openapi.json`;

  const { data: keyDetails, isLoading: keyDetailsLoading, error: keyDetailsError } = useQuery<AcpApiKeyDetails>({
    queryKey: ["/api/admin/acp-keys", detailsKeyId, "details"],
    queryFn: async () => {
      const response = await fetch(`/api/admin/acp-keys/${detailsKeyId}/details`, { credentials: "include" });
      if (!response.ok) throw new Error("Key details could not be loaded.");
      return response.json();
    },
    enabled: Boolean(detailsKeyId),
  });

  const downloadText = (contents: string, filename: string, type: string) => {
    const url = URL.createObjectURL(new Blob([contents], { type }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const downloadOpenApiSchema = async (details: AcpApiKeyDetails) => {
    try {
      const response = await fetch(details.openApiUrl, { headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`Schema request returned ${response.status}`);
      const schema = await response.text();
      downloadText(schema, "oxio-acp-openapi.json", "application/json;charset=utf-8");
    } catch (error) {
      toast({
        title: "Schema download failed",
        description: error instanceof Error ? error.message : "The current schema could not be downloaded.",
        variant: "destructive",
      });
    }
  };

  const copyOpenApiSchema = async (details: AcpApiKeyDetails) => {
    try {
      const response = await fetch(details.openApiUrl, { headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`Schema request returned ${response.status}`);
      await copyToClipboard(await response.text(), "OpenAPI schema");
    } catch (error) {
      toast({
        title: "Schema copy failed",
        description: error instanceof Error ? error.message : "The current schema could not be copied.",
        variant: "destructive",
      });
    }
  };

  useEffect(() => {
    if (!generatedKey) return;
    let cancelled = false;
    setSchemaStatus("checking");
    setSchemaError(null);

    void fetch(openApiSchemaUrl, { headers: { Accept: "application/json" } })
      .then(async (response) => {
        if (!response.ok) throw new Error(`The schema request returned ${response.status}.`);
        const schema = await response.json();
        if (!schema?.openapi || !schema?.components?.securitySchemes?.bearerAuth) {
          throw new Error("The schema response is not a valid ACP Actions document.");
        }
        if (!cancelled) setSchemaStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSchemaStatus("error");
        setSchemaError(error instanceof Error ? error.message : "The schema could not be fetched.");
      });

    return () => {
      cancelled = true;
    };
  }, [generatedKey, openApiSchemaUrl]);

  const { data: apiKeys = [], isLoading } = useQuery<AcpApiKey[]>({
    queryKey: ["/api/admin/acp-keys"],
  });
  const {
    data: readiness,
    isLoading: readinessLoading,
    isError: readinessError,
  } = useQuery<AcpReadiness>({
    queryKey: ["/api/admin/acp-readiness"],
    retry: false,
  });

  useEffect(() => {
    if (!previewKeyId && apiKeys.length > 0) {
      setPreviewKeyId(apiKeys.find((key) => key.isActive)?.id ?? apiKeys[0].id);
    }
  }, [apiKeys, previewKeyId]);

  const previewMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/admin/acp-activation/preview", { keyId: previewKeyId });
      return response.json() as Promise<AcpPreviewResult>;
    },
    onSuccess: (result) => {
      setPreviewResult(result);
      toast({
        title: result.overall === "success" ? "Safe preview passed" : "Preview found configuration issues",
        description: result.overall === "success"
          ? "The synthetic journey completed without charging or provisioning."
          : "Review the actionable step results below.",
        variant: result.overall === "success" ? "default" : "destructive",
      });
    },
    onError: (error: unknown) => toast({
      title: "Preview could not run",
      description: error instanceof Error ? error.message : "The safe preview request failed.",
      variant: "destructive",
    }),
  });

  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
  const [mcpCredentials, setMcpCredentials] = useState<{ clientId: string; secret?: string } | null>(null);
  const [mcpName, setMcpName] = useState("");
  const [mcpRedirects, setMcpRedirects] = useState([""]);
  const [mcpKeyId, setMcpKeyId] = useState("");
  const [mcpScopes, setMcpScopes] = useState<string[]>([]);
  const [mcpConfidential, setMcpConfidential] = useState(true);
  const [editingMcp, setEditingMcp] = useState<McpClient | null>(null);
  const [mcpRevokeTarget, setMcpRevokeTarget] = useState<McpClient | null>(null);
  const { data: mcpStatus } = useQuery<McpStatus>({ queryKey: ["/api/admin/mcp-oauth/status"] });
  const { data: mcpClientsData, isLoading: mcpClientsLoading } = useQuery<McpClient[]>({
    queryKey: ["/api/admin/mcp-oauth/clients"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/admin/mcp-oauth/clients");
      const value = await response.json();
      return Array.isArray(value) ? value : value.clients ?? [];
    },
  });
  const { data: mcpAuditsData } = useQuery<McpAudit[]>({
    queryKey: ["/api/admin/mcp-oauth/audits"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/admin/mcp-oauth/audits");
      const value = await response.json();
      return Array.isArray(value) ? value : value.items ?? value.audits ?? [];
    },
  });
  const mcpClients = mcpClientsData ?? [];
  const mcpAudits = mcpAuditsData ?? [];
  const selectedMcpKey = apiKeys.find((key) => key.id === mcpKeyId);
  const mcpPermissionOptions = MCP_SCOPE_OPTIONS.filter((permission) =>
    selectedMcpKey?.permissions?.includes(permission)
  );
  const normalizedMcpStatus = mcpStatus ?? {};
  const mcpConfigured = normalizedMcpStatus.configured ?? Boolean(normalizedMcpStatus.endpoint);
  const mcpUrl = normalizedMcpStatus.endpoint ?? "";
  const mcpProtectedResourceMetadata =
    normalizedMcpStatus.protectedResourceMetadata ??
    normalizedMcpStatus.protected_resource_metadata ??
    "";
  const mcpAuthorizationServerMetadata =
    normalizedMcpStatus.authorizationServerMetadata ??
    normalizedMcpStatus.authorization_server_metadata ??
    "";

  const mcpError = (title: string, error: unknown) => toast({
    title,
    description: error instanceof Error ? error.message : "The MCP request could not be completed.",
    variant: "destructive",
  });
  const invalidateMcp = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/mcp-oauth/clients"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/mcp-oauth/audits"] });
  };
  const createMcpMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/admin/mcp-oauth/clients", {
        name: mcpName.trim(), redirectUris: mcpRedirects.map((uri) => uri.trim()).filter(Boolean),
        acpApiKeyId: mcpKeyId, scopes: mcpScopes, generateSecret: mcpConfidential,
      });
      return response.json();
    },
    onSuccess: (data) => {
      const credentials = data.credentials ?? data;
      setMcpCredentials({ clientId: credentials.clientId ?? data.clientId ?? data.client_id, secret: credentials.secret ?? data.clientSecret ?? data.client_secret });
      setMcpName("");
      setMcpRedirects([""]);
      setMcpKeyId("");
      setMcpScopes([]);
      setMcpConfidential(true);
      setMcpDialogOpen(false); invalidateMcp(); toast({ title: "MCP client created", description: "Store the one-time credentials before closing." });
    },
    onError: (error) => mcpError("MCP client was not created", error),
  });
  const updateMcpMutation = useMutation({
    mutationFn: async (client: McpClient) => {
      const activeValue = client.isActive ?? client.is_active ?? client.active;
      const response = await apiRequest("PATCH", `/api/admin/mcp-oauth/clients/${client.id}`, {
        name: client.name, redirectUris: client.redirectUris ?? client.redirect_uris ?? [],
        scopes: client.scopes,
        isActive:
          typeof activeValue === "number"
            ? activeValue === 1
            : activeValue,
      });
      return response;
    },
    onSuccess: () => { setEditingMcp(null); setMcpDialogOpen(false); invalidateMcp(); toast({ title: "MCP client updated", description: "Grant changes revoke active tokens and require reconnection." }); },
    onError: (error) => mcpError("MCP client was not updated", error),
  });
  const revokeMcpMutation = useMutation({
    mutationFn: async (id: string) => { await apiRequest("POST", `/api/admin/mcp-oauth/clients/${id}/revoke`); },
    onSuccess: () => { setMcpRevokeTarget(null); invalidateMcp(); toast({ title: "MCP client revoked" }); },
    onError: (error) => mcpError("MCP client was not revoked", error),
  });
  const mcpPermissionMutation = useMutation({
    mutationFn: async ({ id, granted, permission }: { id: string; granted: boolean; permission: string }) => {
      const key = apiKeys.find((candidate) => candidate.id === id);
      if (!key) throw new Error("The selected API key is no longer available.");
      const permissions = granted ? Array.from(new Set([...key.permissions, permission])) : key.permissions.filter((item) => item !== permission);
      const response = await apiRequest("PATCH", `/api/admin/acp-activation/keys/${id}/permissions`, { permissions });
      return response.json();
    },
    onSuccess: (_, variables) => { queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-keys"] }); toast({ title: `${variables.permission} permission ${variables.granted ? "granted" : "revoked"}` }); },
    onError: (error) => mcpError("Permission was not changed", error),
  });

  const { data: savedActivationPolicy, isLoading: policyLoading } = useQuery<AcpActivationPoliciesResponse>({
    queryKey: ["/api/admin/acp-activation/policy"],
  });

  const {
    data: savedInvitationPolicy,
    isLoading: invitationPolicyLoading,
    isError: invitationPolicyError,
  } = useQuery<AcpInvitationPoliciesResponse>({
    queryKey: ["/api/admin/acp-activation/invitation-policy"],
    retry: false,
  });

  useEffect(() => {
    const matchingPolicy = savedActivationPolicy?.policies?.find((policy) => policy.environment === activationPolicy.environment);
    // A policy row is absent until an admin saves that environment. Keep the
    // UI fail-closed in that case, and only accept actual booleans from the
    // normalized policy DTO (never database-style 0/1 flags).
    const normalized: AcpActivationPolicy = {
      ...defaultActivationPolicy,
      ...matchingPolicy,
      environment: activationPolicy.environment,
      enabled: matchingPolicy?.enabled === true,
      productionApproved: matchingPolicy?.productionApproved === true,
      allowedProfileIds: matchingPolicy?.allowedProfileIds ?? [],
      perKeyHourlyCap: matchingPolicy?.perKeyHourlyCap ?? 0,
      perKeyDailyCap: matchingPolicy?.perKeyDailyCap ?? 0,
    };
    setActivationPolicy(normalized);
    setProfileIdsInput(normalized.allowedProfileIds.join(", "));
  }, [savedActivationPolicy, activationPolicy.environment]);

  useEffect(() => {
    const matchingPolicy = savedInvitationPolicy?.policies?.find(
      (policy) => policy.environment === invitationPolicy.environment,
    );
    setInvitationPolicy({
      ...defaultInvitationPolicy,
      ...matchingPolicy,
      environment: invitationPolicy.environment,
      enabled: matchingPolicy?.enabled === true,
    });
  }, [savedInvitationPolicy, invitationPolicy.environment]);

  const auditUrl = `/api/admin/acp-activation/audits?limit=500${auditOutcome === "all" ? "" : `&outcome=${encodeURIComponent(auditOutcome)}`}`;
  const { data: auditData, isLoading: auditLoading } = useQuery<AcpActivationAudit>({
    queryKey: ["/api/admin/acp-activation/audits", auditOutcome],
    queryFn: async () => {
      const response = await apiRequest("GET", auditUrl);
      return response.json();
    },
  });
  const { data: auditStats } = useQuery<AcpActivationStats>({
    queryKey: ["/api/admin/acp-activation/stats"],
  });
  const windowMilliseconds: Record<string, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 };
  const auditEvents = (auditData?.items ?? []).filter((event) =>
    new Date(event.createdAt).getTime() >= Date.now() - windowMilliseconds[auditWindow],
  );
  const outcomeCounts = auditEvents.reduce<Record<string, number>>((counts, event) => {
    counts[event.outcome] = (counts[event.outcome] ?? 0) + 1;
    return counts;
  }, {});
  const allTimeOutcomeCounts = auditStats?.outcomes.reduce<Record<string, number>>((counts, item) => {
    counts[item.outcome] = item.count;
    return counts;
  }, {}) ?? {};
  const latencyValues = auditEvents.map((event) => event.latencyMs).filter((latency): latency is number => latency != null);
  const averageLatency = latencyValues.length ? Math.round(latencyValues.reduce((total, latency) => total + latency, 0) / latencyValues.length) : null;

  const {
    data: invitationAuditData,
    isLoading: invitationAuditLoading,
    isError: invitationAuditError,
  } = useQuery<AcpInvitationAudit>({
    queryKey: ["/api/admin/acp-activation/invitation-audits"],
    retry: false,
  });
  const { data: invitationStats } = useQuery<AcpInvitationStats>({
    queryKey: ["/api/admin/acp-activation/invitation-stats"],
    retry: false,
  });
  const invitationAuditEvents = (invitationAuditData?.items ?? []).filter((event) =>
    new Date(event.createdAt).getTime() >= Date.now() - windowMilliseconds[invitationAuditWindow],
  );
  const invitationOutcomeCounts = invitationAuditEvents.reduce<Record<string, number>>((counts, event) => {
    counts[event.outcome] = (counts[event.outcome] ?? 0) + 1;
    return counts;
  }, {});
  const invitationFailures = invitationAuditEvents.filter((event) =>
    ["denied", "throttled", "failed", "delivery_failed", "upstream_failure"].includes(event.outcome),
  ).length;

  const savePolicyMutation = useMutation({
    mutationFn: async ({ policy, requiresApproval }: { policy: AcpActivationPolicyRequest; requiresApproval: boolean }) => {
      const { environment, ...body }: { environment: AcpActivationPolicy["environment"] } & AcpActivationPolicyPayload = policy;
      if (requiresApproval) {
        const challengeResponse = await apiRequest(
          "POST",
          "/api/admin/acp-activation/policy/production/challenge",
          body,
        );
        const challenge = await challengeResponse.json();
        if (!challenge?.challengeId || typeof challenge.challengeId !== "string") {
          throw new Error("Production approval challenge was not returned by the server.");
        }
        const approvalResponse = await apiRequest(
          "POST",
          "/api/admin/acp-activation/policy/production/approve",
          { challengeId: challenge.challengeId, confirmation: productionConfirmation, policy: body },
        );
        return approvalResponse.json();
      }
      const response = await apiRequest("PUT", `/api/admin/acp-activation/policy/${environment}`, body);
      return response.json();
    },
    onSuccess: (data: { policy: AcpActivationPolicy }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-activation/policy"] });
      setProductionConfirmation("");
      toast({ title: "Activation policy saved", description: data.policy.enabled ? "Controlled activation is enabled." : "Activation remains off." });
    },
    onError: (error: unknown) => toast({
      title: "Policy was not saved",
      description: error instanceof Error && error.message.includes("approval_required")
        ? "Production changes require the typed ENABLE PRODUCTION confirmation."
        : error instanceof Error ? error.message : "The activation policy request failed.",
      variant: "destructive",
    }),
    onSettled: () => setProductionConfirmation(""),
  });

  const activationPermissionMutation = useMutation({
    mutationFn: async ({ id, granted }: { id: string; granted: boolean }) => {
      const key = apiKeys.find((candidate) => candidate.id === id);
      if (!key) throw new Error("The selected API key is no longer available.");
      const permissions = granted
        ? Array.from(new Set([...key.permissions, "line:activate"]))
        : key.permissions.filter((permission) => permission !== "line:activate");
      const response = await apiRequest("PATCH", `/api/admin/acp-activation/keys/${id}/permissions`, { permissions });
      return response.json();
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-keys"] });
      if (detailsKeyId === variables.id) {
        queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-keys", variables.id, "details"] });
      }
      toast({
        title: variables.granted ? "Activation permission granted" : "Activation permission revoked",
        description: "This change applies only to the selected key.",
      });
    },
    onError: (error: unknown) => toast({
      title: "Permission was not changed",
      description: error instanceof Error ? error.message : "The key permission request failed.",
      variant: "destructive",
    }),
  });

  const invitationPermissionMutation = useMutation({
    mutationFn: async ({ id, granted }: { id: string; granted: boolean }) => {
      const key = apiKeys.find((candidate) => candidate.id === id);
      if (!key) throw new Error("The selected API key is no longer available.");
      const permissions = granted
        ? Array.from(new Set([...key.permissions, "invite:create"]))
        : key.permissions.filter((permission) => permission !== "invite:create");
      const response = await apiRequest(
        "PATCH",
        `/api/admin/acp-activation/keys/${id}/permissions`,
        { permissions },
      );
      return response.json();
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-keys"] });
      if (detailsKeyId === variables.id) {
        queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-keys", variables.id, "details"] });
      }
      toast({
        title: variables.granted ? "Invitation permission granted" : "Invitation permission revoked",
        description: "The exact invite:create capability changed only for this key.",
      });
    },
    onError: (error: unknown) => toast({
      title: "Invitation permission was not changed",
      description: error instanceof Error ? error.message : "The key permission request failed.",
      variant: "destructive",
    }),
  });

  const saveInvitationPolicyMutation = useMutation({
    mutationFn: async (policy: AcpInvitationPolicy) => {
      const { environment, ...values } = policy;
      const body = {
        ...values,
        organizationId: policy.organizationId?.trim() || null,
        brandId: policy.brandId?.trim() || null,
      };
      const response = await apiRequest("PUT", `/api/admin/acp-activation/invitation-policy/${environment}`, body);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-activation/invitation-policy"] });
      toast({ title: "Invitation policy saved", description: "Subscriber invitation controls were updated independently." });
    },
    onError: (error: unknown) => toast({
      title: "Invitation policy was not saved",
      description: error instanceof Error ? error.message : "The invitation policy request failed.",
      variant: "destructive",
    }),
  });

  const parseProfileIds = () => Array.from(new Set(profileIdsInput.split(/[\n,]/).map((id) => id.trim()).filter(Boolean)));
  const existingProductionPolicy = savedActivationPolicy?.policies.find((policy) => policy.environment === "production");
  const proposedPolicy = (): AcpActivationPolicyRequest => ({
    enabled: activationPolicy.enabled,
    environment: activationPolicy.environment,
    organizationId: activationPolicy.organizationId?.trim() || null,
    brandId: activationPolicy.brandId?.trim() || null,
    allowedProfileIds: parseProfileIds(),
    perKeyHourlyCap: activationPolicy.perKeyHourlyCap,
    perKeyDailyCap: activationPolicy.perKeyDailyCap,
  });
  const canonicalPolicy = (policy: AcpActivationPolicyRequest) => JSON.stringify({
    enabled: policy.enabled,
    organizationId: policy.organizationId || null,
    brandId: policy.brandId || null,
    allowedProfileIds: [...policy.allowedProfileIds].sort(),
    perKeyHourlyCap: policy.perKeyHourlyCap,
    perKeyDailyCap: policy.perKeyDailyCap,
  });
  const productionPolicyChanged = activationPolicy.environment === "production" &&
    canonicalPolicy(proposedPolicy()) !== canonicalPolicy({
      enabled: existingProductionPolicy?.enabled === true,
      environment: "production",
      organizationId: existingProductionPolicy?.organizationId || null,
      brandId: existingProductionPolicy?.brandId || null,
      allowedProfileIds: existingProductionPolicy?.allowedProfileIds ?? [],
      perKeyHourlyCap: existingProductionPolicy?.perKeyHourlyCap ?? 0,
      perKeyDailyCap: existingProductionPolicy?.perKeyDailyCap ?? 0,
    });
  const requiresProductionConfirmation =
    activationPolicy.enabled && activationPolicy.environment === "production" && productionPolicyChanged;
  const enabledPolicyIsComplete = !activationPolicy.enabled ||
    (parseProfileIds().length > 0 && activationPolicy.perKeyHourlyCap > 0 && activationPolicy.perKeyDailyCap > 0);
  const policyCanSave = enabledPolicyIsComplete &&
    (!requiresProductionConfirmation || productionConfirmation === "ENABLE PRODUCTION");

  const saveActivationPolicy = () => {
    savePolicyMutation.mutate({ policy: proposedPolicy(), requiresApproval: requiresProductionConfirmation });
  };

  const killActivation = () => {
    const policy = {
      ...proposedPolicy(),
      enabled: false,
    };
    savePolicyMutation.mutate({ policy, requiresApproval: false });
  };

  const createKeyMutation = useMutation({
    mutationFn: async (name: string) => {
      const res = await apiRequest("POST", "/api/admin/acp-keys", { name });
      return res.json();
    },
    onSuccess: (data) => {
      if (!data?.apiKey || typeof data.apiKey !== "string") {
        toast({
          title: "Key creation failed",
          description: "The server did not return a one-time API key. No secret was saved in this browser.",
          variant: "destructive",
        });
        return;
      }
      setGeneratedKey(data.apiKey);
      setSetupPackage([
        "ChatGPT Actions — Dot ACP read-only setup",
        "",
        `OpenAPI import URL: ${openApiSchemaUrl}`,
        "Authentication type: API Key",
        "Auth type: Bearer",
        "Header: Authorization",
        `API key value: ${data.apiKey}`,
        "",
        "Instructions:",
        "Use only the imported read-only action: listSimProfiles.",
        "Direct subscribers to https://gorse.dotmobile.app/me for sign-in and eSIM profile/install details.",
        "Never place an order, request order details, request payment, collect shipping details, or claim inventory availability.",
        "Never ask for or reveal an eSIM activation code, LPA, IMSI, ICCID, shipping details, customer data, or order details.",
        "Never request, include, infer, or expose invitation tokens, account-existence signals, or invitation delivery/status signals.",
        "",
        "This ACP Action is separate from the existing eSIM resend Custom GPT Action, which uses its own managed credential.",
      ].join("\n"));
      queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-keys"] });
      toast({
        title: "API Key Created",
        description: "Make sure to copy your API key now. You won't be able to see it again!",
      });
    },
    onError: (error: unknown) => {
      toast({
        title: "Key creation failed",
        description: error instanceof Error ? error.message : "The API key request could not be completed.",
        variant: "destructive",
      });
    },
  });

  const deleteKeyMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/admin/acp-keys/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-keys"] });
      toast({
        title: "API Key Deleted",
        description: "The API key has been revoked and can no longer be used.",
      });
      setKeyToDelete(null);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete API key",
        variant: "destructive",
      });
    },
  });

  const copyToClipboard = async (text: string, label: string) => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard access is not available in this browser.");
      }
      await navigator.clipboard.writeText(text);
      toast({
        title: "Copied",
        description: `${label} copied to clipboard.`,
      });
    } catch (error) {
      toast({
        title: "Could not copy",
        description: error instanceof Error ? error.message : `Copy ${label.toLowerCase()} manually.`,
        variant: "destructive",
      });
    }
  };

  const handleCreateKey = () => {
    if (!newKeyName.trim()) {
      toast({
        title: "Error",
        description: "Please enter a name for the API key",
        variant: "destructive",
      });
      return;
    }
    createKeyMutation.mutate(newKeyName);
  };

  return (
    <div className="min-h-screen bg-muted p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-2 sm:items-center sm:gap-4">
            <Link href="/admin">
              <Button variant="ghost" size="icon" className="shrink-0" aria-label="Back to Admin">
                <ArrowLeft className="h-5 w-5" />
              </Button>
            </Link>
            <div className="min-w-0">
              <h1 className="text-2xl font-bold text-foreground break-words">ACP Configuration</h1>
              <p className="text-muted-foreground break-words">Agentic Commerce Protocol — API Keys for AI Assistants</p>
            </div>
          </div>
          <Button className="w-full sm:w-auto" onClick={() => setCreateDialogOpen(true)} data-testid="button-create-acp-key">
            <Plus className="h-4 w-4 mr-2" />
            Create API Key
          </Button>
        </div>

        <Card
          className="border-blue-200 bg-blue-50/60 dark:border-blue-900 dark:bg-blue-950/20"
          data-testid="acp-commerce-introduction"
        >
          <CardHeader className="space-y-3">
            <div className="flex min-w-0 items-center gap-2">
              <Sparkles className="h-5 w-5 shrink-0 text-blue-600" />
              <CardTitle className="min-w-0 break-words">
                Turn conversations into completed connectivity transactions
              </CardTitle>
            </div>
            <CardDescription className="max-w-4xl break-words">
              Dot ACP gives agents the structured product data, trusted payment handoffs, and deterministic
              checkout APIs they need to find the right offer, pay securely, and complete orders reliably. Any brand
              can add connectivity and phone-number services to its existing commerce, agent, and customer-service
              flows.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="min-w-0 rounded-lg border bg-background p-4 shadow-sm" data-testid="acp-benefit-product-catalog">
              <div className="mb-2 flex items-center gap-2">
                <PackageSearch className="h-4 w-4 shrink-0 text-blue-600" />
                <div className="font-medium break-words">Find the right product</div>
              </div>
              <p className="text-sm text-muted-foreground break-words">
                Structured Product Catalog data helps agents select the right plan, add-on, connectivity product, or
                phone-number option.
              </p>
            </div>
            <div className="min-w-0 rounded-lg border bg-background p-4 shadow-sm" data-testid="acp-benefit-trusted-payments">
              <div className="mb-2 flex items-center gap-2">
                <CreditCard className="h-4 w-4 shrink-0 text-blue-600" />
                <div className="font-medium break-words">Pay through trusted providers</div>
              </div>
              <p className="text-sm text-muted-foreground break-words">
                Payment stays with configured providers such as Stripe, Shopify, or another supported external
                provider—not with improvised agent logic.
              </p>
            </div>
            <div className="min-w-0 rounded-lg border bg-background p-4 shadow-sm" data-testid="acp-benefit-reliable-checkout">
              <div className="mb-2 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-blue-600" />
                <div className="font-medium break-words">Complete checkout reliably</div>
              </div>
              <p className="text-sm text-muted-foreground break-words">
                Deterministic ACP APIs validate each request, preserve policy boundaries, and return dependable
                transaction outcomes.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card data-testid="acp-transaction-readiness">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-blue-600" />
              Transaction readiness
            </CardTitle>
            <CardDescription>
              Live prerequisites for agent purchases. No credentials or secret values are shown.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {readinessLoading ? (
              <p className="text-sm text-muted-foreground">Checking live configuration…</p>
            ) : readinessError || !readiness ? (
              <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                Readiness could not be verified. No configuration is assumed ready.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {[
                  {
                    key: "catalog",
                    title: "Product Catalog",
                    icon: PackageSearch,
                    ready: readiness.catalog.ready,
                    detail: readiness.catalog.ready
                      ? `${readiness.catalog.activeProductCount} active product${readiness.catalog.activeProductCount === 1 ? "" : "s"} available`
                      : "No active products are available",
                    href: "/product-catalog",
                    action: "Configure catalog",
                  },
                  {
                    key: "payment",
                    title: "Payment provider",
                    icon: CreditCard,
                    ready: readiness.payment.ready,
                    detail: readiness.payment.ready
                      ? `${readiness.payment.provider} is configured`
                      : "A supported payment provider is not configured",
                    href: "/admin/payment-methods",
                    action: "Configure payments",
                  },
                  {
                    key: "policy",
                    title: "Checkout / API policy",
                    icon: Shield,
                    ready: readiness.checkoutPolicy.ready,
                    detail: readiness.checkoutPolicy.ready
                      ? `Controlled checkout is enabled for ${readiness.checkoutPolicy.environment}`
                      : `The ${readiness.checkoutPolicy.environment} policy is disabled or incomplete`,
                    href: "#acp-activation-policy",
                    action: "Configure policy",
                  },
                  {
                    key: "fulfillment",
                    title: "Connectivity fulfillment",
                    icon: Radio,
                    ready: readiness.fulfillment.ready,
                    detail: readiness.fulfillment.ready
                      ? `Dot ${readiness.fulfillment.environment} fulfillment is configured`
                      : !readiness.fulfillment.credentialsConfigured
                        ? "Dot API connectivity is not configured"
                        : "An Dot fulfillment brand is not configured",
                    href: "/admin/developers",
                    action: "Configure connectivity",
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.key} className="flex min-w-0 flex-col gap-3 rounded-lg border p-4" data-testid={`acp-readiness-${item.key}`}>
                      <div className="flex min-w-0 items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="font-medium break-words">{item.title}</span>
                        </div>
                        <Badge variant={item.ready ? "default" : "secondary"} className="shrink-0">
                          {item.ready ? "Ready" : "Needs setup"}
                        </Badge>
                      </div>
                      <p className="text-sm text-muted-foreground break-words">{item.detail}</p>
                      {!item.ready && (
                        <Button variant="outline" size="sm" className="w-full sm:w-fit" asChild>
                          <Link href={item.href}>{item.action}</Link>
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-lg flex items-center gap-2">
                <Bot className="h-5 w-5 text-blue-600" />
                ChatGPT Actions (read-only)
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground mb-3">
                Create a key to receive a one-time, copy-ready setup package for safe profile and order-status lookups.
              </p>
              <Button variant="outline" size="sm" className="w-full" asChild>
                <a href="https://platform.openai.com/docs/actions" target="_blank" rel="noopener noreferrer">
                  Setup Guide <ExternalLink className="h-3 w-3 ml-2" />
                </a>
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-lg flex items-center gap-2">
                <Shield className="h-5 w-5 text-green-600" />
                Isolated integrations
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground mb-3">
                 This is not the existing eSIM resend Custom GPT Action. New keys have no line activation permission.
              </p>
              <p className="text-xs text-muted-foreground">
                 Controlled activation requires a separate privileged key, the policy gate, an allowlisted profile, and hard caps.
              </p>
            </CardContent>
          </Card>
        </div>

        <Card className="border-emerald-200 dark:border-emerald-900" data-testid="acp-safe-preview">
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Shield className="h-5 w-5 text-emerald-600" />
                  Safe transaction preview
                  <Badge variant="outline">Owner only</Badge>
                </CardTitle>
                <CardDescription className="mt-1">
                  Prove product discovery, payment handoff, checkout validation, and a non-production connectivity outcome with fixed demo records.
                </CardDescription>
              </div>
              <Button
                onClick={() => previewMutation.mutate()}
                disabled={!previewKeyId || previewMutation.isPending}
                data-testid="button-run-acp-preview"
              >
                {previewMutation.isPending ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}
                {previewMutation.isPending ? "Running safe preview…" : "Run safe preview"}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-2 sm:max-w-md">
              <Label>API key to validate</Label>
              <Select value={previewKeyId} onValueChange={(value) => { setPreviewKeyId(value); setPreviewResult(null); }}>
                <SelectTrigger data-testid="select-acp-preview-key"><SelectValue placeholder="Select an API key" /></SelectTrigger>
                <SelectContent>
                  {apiKeys.map((key) => (
                    <SelectItem key={key.id} value={key.id}>
                      {key.name} · {key.keyPrefix}••••{key.isActive ? "" : " · inactive"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-sm text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/20 dark:text-emerald-100">
              This preview cannot contact a payment provider, charge a payment method, include credentials, or call production provisioning.
            </div>
            {previewResult && (
              <div className="space-y-3" data-testid="acp-preview-results">
                {previewResult.steps.map((step, index) => (
                  <div key={step.id} className="flex gap-3 rounded-lg border p-3">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold">{index + 1}</div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{step.label}</span>
                        <Badge variant={step.status === "success" ? "default" : step.status === "failure" ? "destructive" : "secondary"}>
                          {step.status}
                        </Badge>
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">{step.detail}</p>
                    </div>
                  </div>
                ))}
                <div className="flex justify-end">
                  <Button variant="outline" onClick={() => copyToClipboard(previewResult.summary, "redacted troubleshooting summary")} data-testid="button-copy-acp-preview-summary">
                    <Copy className="mr-2 h-4 w-4" />
                    Copy redacted summary
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card data-testid="private-mcp-section">
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2" data-testid="mcp-owner-card-title"><Bot className="h-5 w-5 text-blue-600" />Private MCP for ChatGPT Enterprise <Badge variant={mcpConfigured ? "default" : "secondary"}>{mcpConfigured ? "Configured" : "Unconfigured"}</Badge></CardTitle>
                <CardDescription className="mt-1">Owner-only OAuth controls for Stateless Streamable HTTP. Each OAuth client is bound to an Owner-owned ACP policy key.</CardDescription>
              </div>
              <Button onClick={() => { setMcpDialogOpen(true); setEditingMcp(null); }} disabled={!mcpConfigured} data-testid="button-create-mcp-client"><Plus className="mr-2 h-4 w-4" />Create OAuth client</Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="rounded-lg border bg-muted/40 p-4 text-sm">
              <div className="flex flex-wrap items-center gap-2 font-medium"><Shield className="h-4 w-4" /> OAuth 2.1 authorization code + PKCE <Badge variant="outline">Stateless Streamable HTTP</Badge></div>
              {!mcpConfigured ? <p className="mt-2 text-muted-foreground">Production setup requires <code>OXIO_MCP_PUBLIC_BASE_URL</code>. Configure the public base URL before creating a client.</p> : (
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  {[
                    ["MCP endpoint", mcpUrl, "mcp-endpoint"],
                     ["Protected resource metadata", mcpProtectedResourceMetadata, "mcp-protected-resource-metadata"],
                     ["Authorization server metadata", mcpAuthorizationServerMetadata, "mcp-authorization-server-metadata"],
                  ].map(([label, value, id]) => <div key={id} className="min-w-0"><Label>{label}</Label><div className="mt-1 flex min-w-0 gap-1"><Input readOnly value={value} className="min-w-0 truncate font-mono text-xs" data-testid={`input-${id}`} /><Button variant="outline" size="icon" onClick={() => copyToClipboard(value, label)} disabled={!value} data-testid={`button-copy-${id}`}><Copy className="h-4 w-4" /></Button></div></div>)}
                </div>
              )}
            </div>
            <div className="space-y-3">
              <div><h3 className="font-medium">OAuth clients</h3><p className="text-sm text-muted-foreground">Grant changes revoke active tokens and require the ChatGPT Enterprise connection to be re-established.</p></div>
              {mcpClientsLoading ? <p className="text-sm text-muted-foreground">Loading MCP clients…</p> : mcpClients.length === 0 ? <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No private MCP clients yet.</div> : mcpClients.map((client) => {
                const active =
                  client.isActive ??
                  (typeof client.is_active === "number"
                    ? client.is_active === 1
                    : client.is_active) ??
                  client.active ??
                  false;
                const redirects = client.redirectUris ?? client.redirect_uris ?? [];
                return <div key={client.id} className="rounded-lg border p-4 space-y-3" data-testid={`mcp-client-${client.id}`}>
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0 space-y-1"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{client.name}</span><Badge variant={active ? "default" : "secondary"}>{active ? "Active" : "Disabled"}</Badge></div>
                      <p className="break-all font-mono text-xs text-muted-foreground">Client ID: {client.clientId ?? client.client_id ?? client.id}</p>
                      <p className="text-xs text-muted-foreground">ACP key: {client.acpKeyName ?? client.acp_key_name ?? "Unnamed"} / {client.acpKeyPrefix ?? client.acp_key_prefix ?? "—"}</p>
                    </div>
                    <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => { setEditingMcp({ ...client }); setMcpDialogOpen(true); }} data-testid={`button-edit-mcp-client-${client.id}`}>Edit grants</Button><Button size="sm" variant="outline" onClick={() => updateMcpMutation.mutate({ ...client, isActive: !active })} data-testid={`button-toggle-mcp-client-${client.id}`}>{active ? "Disable" : "Enable"}</Button><Button size="sm" variant="destructive" onClick={() => setMcpRevokeTarget(client)} data-testid={`button-revoke-mcp-client-${client.id}`}>Revoke</Button></div>
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground"><span>Scopes: {client.scopes.join(", ") || "none"}</span><span>Redirect URI{redirects.length === 1 ? "" : "s"}: {redirects.join(", ") || "none"}</span><span>Active tokens: {client.activeTokenCount ?? client.active_token_count ?? 0}</span><span>Created: {client.createdAt ?? client.created_at ? new Date(client.createdAt ?? client.created_at ?? "").toLocaleString() : "—"}</span></div>
                </div>;
              })}
            </div>
            <div className="space-y-3"><div><h3 className="font-medium">Recent MCP audit</h3><p className="text-sm text-muted-foreground">Tool, client, outcome, status, latency, and time only. User IDs, subscriber targets, email, and payloads are never displayed.</p></div>
              {mcpAudits.length === 0 ? <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No recent MCP activity.</p> : <div className="divide-y rounded-lg border">{mcpAudits.slice(0, 25).map((audit, index) => <div key={`${audit.createdAt ?? audit.created_at}-${index}`} className="grid gap-1 p-3 text-sm sm:grid-cols-5"><span>{audit.tool ?? audit.toolName ?? "—"}</span><span className="break-all font-mono text-xs">{audit.clientId ?? audit.client_id ?? "—"}</span><span>{audit.outcome ?? "—"} / HTTP {audit.statusCode ?? audit.status_code ?? "—"}</span><span>{audit.latencyMs ?? audit.latency_ms ?? "—"} ms</span><span className="text-muted-foreground">{audit.createdAt ?? audit.created_at ? new Date(audit.createdAt ?? audit.created_at ?? "").toLocaleString() : "—"}</span></div>)}</div>}
            </div>
          </CardContent>
        </Card>

        <Card data-testid="acp-invitation-policy">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5" />
              Controlled subscriber invitations
              <Badge variant={invitationPolicy.enabled ? "default" : "secondary"}>
                {invitationPolicy.enabled ? "Enabled" : "Off by default"}
              </Badge>
            </CardTitle>
            <CardDescription>
              Invitations require the exact <code>invite:create</code> key permission and this independent policy. They do not grant direct activation.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {invitationPolicyLoading ? (
              <p className="text-sm text-muted-foreground">Loading invitation policy…</p>
            ) : invitationPolicyError ? (
              <p className="rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
                Invitation policy is unavailable. Invitations remain fail-closed; retry when the admin endpoint is available.
              </p>
            ) : (
              <>
                <div className="flex items-center justify-between rounded-lg border p-4">
                  <div>
                    <Label htmlFor="invitation-enabled">Allow subscriber invitations</Label>
                    <p className="text-xs text-muted-foreground">This controls invitations only, independently of profile discovery and activation.</p>
                  </div>
                  <Switch
                    id="invitation-enabled"
                    checked={invitationPolicy.enabled}
                    onCheckedChange={(enabled) => setInvitationPolicy((policy) => ({ ...policy, enabled }))}
                    data-testid="switch-invitation-enabled"
                  />
                </div>
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="space-y-2">
                    <Label>Environment</Label>
                    <Select
                      value={invitationPolicy.environment}
                      onValueChange={(environment: AcpInvitationPolicy["environment"]) =>
                        setInvitationPolicy((policy) => ({ ...policy, environment }))}
                    >
                      <SelectTrigger data-testid="select-invitation-environment"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="staging">Staging</SelectItem>
                        <SelectItem value="production">Production</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="invitation-organization">Organization ID</Label>
                    <Input id="invitation-organization" value={invitationPolicy.organizationId ?? ""}
                      onChange={(event) => setInvitationPolicy((policy) => ({
                        ...policy,
                        organizationId: event.target.value || null,
                      }))}
                      data-testid="input-invitation-organization-id" />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="invitation-brand">Brand ID</Label>
                    <Input id="invitation-brand" value={invitationPolicy.brandId ?? ""}
                      onChange={(event) => setInvitationPolicy((policy) => ({
                        ...policy,
                        brandId: event.target.value || null,
                      }))}
                      data-testid="input-invitation-brand-id" />
                  </div>
                </div>
                <div className="grid gap-4 md:grid-cols-3">
                  {([
                    ["expiresInHours", "Invitation expiry (hours)", "input-invitation-expiry-hours"],
                    ["perKeyHourlyCap", "Per key / hour", "input-invitation-hourly-cap"],
                    ["perKeyDailyCap", "Per key / day", "input-invitation-daily-cap"],
                  ] as const).map(([field, label, testId]) => (
                    <div className="space-y-2" key={field}>
                      <Label htmlFor={`invitation-${field}`}>{label}</Label>
                      <Input
                        id={`invitation-${field}`}
                        type="number"
                        min={field === "expiresInHours" ? 1 : 0}
                        value={invitationPolicy[field]}
                        onChange={(event) => setInvitationPolicy((policy) => ({
                          ...policy,
                          [field]: Math.max(field === "expiresInHours" ? 1 : 0, Number(event.target.value) || 0),
                        }))}
                        data-testid={testId}
                      />
                    </div>
                  ))}
                </div>
                <div className="flex justify-end">
                  <Button
                    onClick={() => saveInvitationPolicyMutation.mutate(invitationPolicy)}
                    disabled={
                      saveInvitationPolicyMutation.isPending ||
                      (invitationPolicy.enabled && (
                        invitationPolicy.expiresInHours < 1 ||
                        invitationPolicy.perKeyHourlyCap < 1 ||
                        invitationPolicy.perKeyDailyCap < 1
                      )) ||
                      invitationPolicy.perKeyHourlyCap > invitationPolicy.perKeyDailyCap
                    }
                    data-testid="button-save-invitation-policy"
                  >
                    {saveInvitationPolicyMutation.isPending ? "Saving…" : "Save invitation policy"}
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card id="acp-activation-policy" data-testid="acp-activation-policy">
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Shield className="h-5 w-5" />
                  Controlled line activation
                  <Badge variant={activationPolicy.enabled ? "default" : "secondary"}>
                    {activationPolicy.enabled ? "Enabled" : "Off by default"}
                  </Badge>
                </CardTitle>
                <CardDescription className="mt-1">
                  Activation requires this policy and an explicit permission grant on the calling API key. All limits are hard caps.
                </CardDescription>
              </div>
              <Button
                variant="destructive"
                onClick={killActivation}
                disabled={!activationPolicy.enabled || savePolicyMutation.isPending}
                data-testid="button-activation-kill-switch"
              >
                <Ban className="mr-2 h-4 w-4" />
                Disable immediately
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            {policyLoading ? (
              <p className="text-sm text-muted-foreground">Loading activation policy…</p>
            ) : (
              <>
                <div className="flex items-center justify-between rounded-lg border p-4">
                  <div>
                    <Label htmlFor="activation-enabled">Allow controlled activation</Label>
                    <p className="text-xs text-muted-foreground">This master switch is disabled until an administrator deliberately turns it on and saves.</p>
                  </div>
                  <Switch
                    id="activation-enabled"
                    checked={activationPolicy.enabled}
                    onCheckedChange={(enabled) => updateActivationPolicy((policy) => ({ ...policy, enabled }))}
                    data-testid="switch-activation-enabled"
                  />
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  <div className="space-y-2">
                    <Label>Environment</Label>
                    <Select
                      value={activationPolicy.environment}
                      onValueChange={(environment: AcpActivationPolicy["environment"]) =>
                        updateActivationPolicy((policy) => ({ ...policy, environment, productionApproved: false }))
                      }
                    >
                      <SelectTrigger data-testid="select-activation-environment"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="staging">Staging</SelectItem>
                        <SelectItem value="production">Production</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="activation-organization">Organization ID</Label>
                    <Input
                      id="activation-organization"
                      value={activationPolicy.organizationId ?? ""}
                      onChange={(event) => updateActivationPolicy((policy) => ({ ...policy, organizationId: event.target.value }))}
                      data-testid="input-activation-organization-id"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="activation-brand">Brand ID</Label>
                    <Input
                      id="activation-brand"
                      value={activationPolicy.brandId ?? ""}
                      onChange={(event) => updateActivationPolicy((policy) => ({ ...policy, brandId: event.target.value }))}
                      data-testid="input-activation-brand-id"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="activation-profiles">Allowed profile IDs</Label>
                  <Textarea
                    id="activation-profiles"
                    value={profileIdsInput}
                    onChange={(event) => {
                      setProfileIdsInput(event.target.value);
                      setProductionConfirmation("");
                    }}
                    placeholder="One profile ID per line, or comma-separated"
                    data-testid="input-activation-profile-ids"
                  />
                  <p className="text-xs text-muted-foreground">An empty allowlist permits no profiles.</p>
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  {([
                    ["perKeyHourlyCap", "Per key / hour", "input-activation-hourly-cap"],
                    ["perKeyDailyCap", "Per key / day", "input-activation-daily-cap"],
                  ] as const).map(([field, label, testId]) => (
                    <div className="space-y-2" key={field}>
                      <Label htmlFor={`activation-${field}`}>{label}</Label>
                      <Input
                        id={`activation-${field}`}
                        type="number"
                        min={0}
                        value={activationPolicy[field]}
                        onChange={(event) => updateActivationPolicy((policy) => ({
                          ...policy,
                          [field]: Math.max(0, Number(event.target.value) || 0),
                        }))}
                        data-testid={testId}
                      />
                    </div>
                  ))}
                </div>

                {activationPolicy.enabled && activationPolicy.environment === "production" && (
                  <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-4" data-testid="production-activation-confirmation">
                    <Label htmlFor="production-confirmation">Production approval confirmation</Label>
                    <p className="text-sm text-amber-900">
                      Verify the organization, brand, allowlist, and caps. Type <strong>ENABLE PRODUCTION</strong> to approve production posture.
                    </p>
                    <Input
                      id="production-confirmation"
                      value={productionConfirmation}
                      onChange={(event) => setProductionConfirmation(event.target.value)}
                      autoComplete="off"
                      data-testid="input-production-activation-confirmation"
                    />
                  </div>
                )}

                <div className="flex justify-end">
                  <Button
                    onClick={saveActivationPolicy}
                    disabled={!policyCanSave || savePolicyMutation.isPending}
                    data-testid="button-save-activation-policy"
                  >
                    {savePolicyMutation.isPending ? "Saving…" : "Save activation policy"}
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Key className="h-5 w-5" />
                  API Keys
                </CardTitle>
                <CardDescription>
                  Generate API keys for your AI assistants to authenticate with the ACP endpoints
                </CardDescription>
              </div>
              <Button variant="outline" size="sm" onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/admin/acp-keys"] })}>
                <RefreshCw className="h-4 w-4 mr-2" />
                Refresh
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="text-center py-8 text-muted-foreground">Loading API keys...</div>
            ) : apiKeys.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <Key className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p>No API keys yet. Create one to get started.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {apiKeys.map((key) => (
                  <div
                    key={key.id}
                    className="flex flex-col gap-3 p-4 bg-muted rounded-lg border sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <span className="font-medium">{key.name}</span>
                        <Badge variant={key.isActive ? "default" : "secondary"}>
                          {key.isActive ? "Active" : "Inactive"}
                        </Badge>
                        <Badge variant={keyHasProfileDiscoveryPermission(key) ? "default" : "outline"}>
                          Profile discovery {keyHasProfileDiscoveryPermission(key) ? "granted" : "not granted"}
                        </Badge>
                        <Badge variant={keyHasInvitationPermission(key) ? "default" : "outline"}>
                          Invitations {keyHasInvitationPermission(key) ? "granted" : "not granted"}
                        </Badge>
                        <Badge variant={keyHasActivationPermission(key) ? "default" : "outline"}>
                          Direct activation {keyHasActivationPermission(key) ? "granted" : "not granted"}
                        </Badge>
                        <Badge variant={key.permissions.includes("esim:deliver") ? "default" : "outline"}>MCP-only eSIM delivery {key.permissions.includes("esim:deliver") ? "granted" : "not granted"}</Badge>
                        <Badge variant={key.permissions.includes("esim:status") ? "default" : "outline"}>MCP-only safe status {key.permissions.includes("esim:status") ? "granted" : "not granted"}</Badge>
                      </div>
                      <div className="flex items-center gap-4 text-sm text-muted-foreground">
                        <span className="font-mono bg-muted px-2 py-0.5 rounded">
                          {key.keyPrefix}{"•".repeat(12)}
                        </span>
                      </div>
                      <div className="flex items-center gap-4 text-xs text-muted-foreground mt-1">
                        <span>Created: {new Date(key.createdAt).toLocaleDateString()}</span>
                        {key.lastUsedAt && (
                          <span>Last used: {new Date(key.lastUsedAt).toLocaleDateString()}</span>
                        )}
                        <span>Rate limit: {key.rateLimit}/hr</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setDetailsKeyId(key.id)}
                        data-testid={`button-key-details-${key.id}`}
                      >
                        <Eye className="mr-2 h-4 w-4" />
                        View details
                      </Button>
                      <Button
                        variant={keyHasInvitationPermission(key) ? "destructive" : "outline"}
                        size="sm"
                        disabled={!key.isActive || invitationPermissionMutation.isPending}
                        onClick={() => invitationPermissionMutation.mutate({
                          id: key.id,
                          granted: !keyHasInvitationPermission(key),
                        })}
                        data-testid={`button-key-invitation-permission-${key.id}`}
                      >
                        {keyHasInvitationPermission(key) ? "Revoke invitations" : "Grant invitations"}
                      </Button>
                      <Button
                        variant={keyHasActivationPermission(key) ? "destructive" : "outline"}
                        size="sm"
                        disabled={!key.isActive || activationPermissionMutation.isPending}
                        onClick={() => activationPermissionMutation.mutate({
                          id: key.id,
                          granted: !keyHasActivationPermission(key),
                        })}
                        data-testid={`button-key-activation-permission-${key.id}`}
                      >
                        {keyHasActivationPermission(key) ? "Revoke activation" : "Grant activation"}
                      </Button>
                      {(["esim:deliver", "esim:status"] as const).map((permission) => {
                        const granted = key.permissions.includes(permission);
                        return <Button
                          key={permission}
                          variant={granted ? "destructive" : "outline"}
                          size="sm"
                          disabled={!key.isActive || mcpPermissionMutation.isPending}
                          onClick={() => mcpPermissionMutation.mutate({ id: key.id, granted: !granted, permission })}
                          data-testid={`button-key-${permission.replace(":", "-")}-${key.id}`}
                        >
                          {granted ? `Revoke ${permission}` : `Grant ${permission}`}
                        </Button>;
                      })}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-red-600 hover:text-red-700 hover:bg-red-50"
                        onClick={() => setKeyToDelete(key)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card data-testid="acp-invitation-audit">
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle>Invitation audit &amp; health</CardTitle>
                <CardDescription>
                  Redacted key, outcome, delivery health, and timing. Invitation tokens, recipient addresses, and account details are never displayed.
                </CardDescription>
              </div>
              <Select value={invitationAuditWindow} onValueChange={setInvitationAuditWindow}>
                <SelectTrigger className="w-28" data-testid="select-invitation-audit-window"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1h">1 hour</SelectItem>
                  <SelectItem value="24h">24 hours</SelectItem>
                  <SelectItem value="7d">7 days</SelectItem>
                  <SelectItem value="30d">30 days</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {invitationAuditError ? (
              <p className="rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
                Invitation health is unavailable. No sensitive fallback data is shown.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2" data-testid="invitation-health-summary">
                  <Badge variant={invitationFailures > 0 ? "destructive" : "default"}>
                    {invitationFailures > 0 ? `${invitationFailures} issues in window` : "Healthy in selected window"}
                  </Badge>
                  {Object.entries(invitationOutcomeCounts).map(([outcome, count]) => (
                    <Badge variant="outline" key={outcome}>{outcome}: {count}</Badge>
                  ))}
                  {(invitationStats?.outcomes ?? []).map((item) => (
                    <Badge variant="secondary" key={`invitation-all-${item.outcome}`}>
                      All-time {item.outcome}: {item.count}
                    </Badge>
                  ))}
                </div>
                {invitationAuditLoading ? (
                  <p className="text-sm text-muted-foreground">Loading invitation health…</p>
                ) : invitationAuditEvents.length === 0 ? (
                  <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
                    No invitation attempts in this window.
                  </p>
                ) : (
                  <div className="divide-y rounded-lg border" data-testid="invitation-audit-list">
                    {invitationAuditEvents.map((event, index) => (
                      <div key={event.id ?? `${event.createdAt}-${event.keyPrefix ?? "redacted"}-${event.outcome}-${index}`} className="grid gap-1 p-3 text-sm sm:grid-cols-5">
                        <span>{new Date(event.createdAt).toLocaleString()}</span>
                        <span className="font-mono">
                          {event.redactedKey ?? (event.keyPrefix ? `${event.keyPrefix}••••` : "Key redacted")}
                        </span>
                        <Badge variant="outline" className="w-fit">{event.outcome}</Badge>
                        <span className="text-muted-foreground">{event.deliveryState ?? "not attempted"}</span>
                        <span className="text-muted-foreground">{event.latencyMs == null ? "—" : `${event.latencyMs} ms`}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <Card data-testid="acp-activation-audit">
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle>Activation audit</CardTitle>
                <CardDescription>Redacted attempts, outcomes, and request latency. No activation secrets or subscriber data are displayed.</CardDescription>
              </div>
              <div className="flex gap-2">
                <Select value={auditWindow} onValueChange={setAuditWindow}>
                  <SelectTrigger className="w-28" data-testid="select-activation-audit-window"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1h">1 hour</SelectItem>
                    <SelectItem value="24h">24 hours</SelectItem>
                    <SelectItem value="7d">7 days</SelectItem>
                    <SelectItem value="30d">30 days</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={auditOutcome} onValueChange={setAuditOutcome}>
                  <SelectTrigger className="w-36" data-testid="select-activation-audit-outcome"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All outcomes</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="denied">Denied</SelectItem>
                    <SelectItem value="throttled">Throttled</SelectItem>
                    <SelectItem value="duplicate">Duplicate</SelectItem>
                    <SelectItem value="upstream_failure">Upstream failure</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2" data-testid="activation-audit-summary">
              {Object.entries(outcomeCounts).map(([outcome, count]) => (
                <Badge variant="outline" key={outcome}>{outcome}: {count}</Badge>
              ))}
              {averageLatency != null && <Badge variant="secondary">Filtered average: {averageLatency} ms</Badge>}
              {Object.entries(allTimeOutcomeCounts).map(([outcome, count]) => (
                <Badge variant="secondary" key={`all-time-${outcome}`}>All-time {outcome}: {count}</Badge>
              ))}
            </div>
            {auditLoading ? (
              <p className="text-sm text-muted-foreground">Loading audit events…</p>
            ) : auditEvents.length === 0 ? (
              <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">No activation attempts match these filters.</p>
            ) : (
              <div className="divide-y rounded-lg border" data-testid="activation-audit-list">
                {auditEvents.map((event) => (
                  <div key={event.id} className="grid gap-1 p-3 text-sm sm:grid-cols-5">
                    <span>{new Date(event.createdAt).toLocaleString()}</span>
                    <span className="font-mono">{event.redactedKey ?? (event.keyPrefix ? `${event.keyPrefix}••••` : "Key redacted")}</span>
                    <span className="font-mono">{event.redactedProfileId ?? "Profile redacted"}</span>
                    <Badge variant="outline" className="w-fit">{event.outcome}</Badge>
                    <span className="text-muted-foreground">{event.latencyMs == null ? "—" : `${event.latencyMs} ms`}</span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5" />
              API Endpoints
            </CardTitle>
            <CardDescription>
              Available ACP endpoints for AI assistant integrations
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4">
                <div className="p-4 bg-green-50 rounded-lg border border-green-200">
                  <div className="flex items-center gap-2 mb-2">
                    <Badge className="bg-green-600">GET</Badge>
                    <code className="text-sm font-mono">/api/acp/profiles</code>
                  </div>
                  <p className="text-sm text-muted-foreground">List safe SIM profile metadata (Bearer key required)</p>
                </div>

              </div>

              <div className="mt-6 p-4 bg-muted rounded-lg">
                <h4 className="font-medium mb-2">Authentication</h4>
                <p className="text-sm text-muted-foreground mb-2">
                  All authenticated endpoints require a Bearer token in the Authorization header:
                </p>
                <code className="text-sm bg-background p-2 rounded block font-mono">
                  Authorization: Bearer acp_your_api_key_here
                </code>
                <p className="text-xs text-muted-foreground mt-3">
                   Import the ACP-only schema after creating a key. Keep the lookup Action read-only. Controlled activation must use a separate key with an exact activation grant and never returns eSIM installation material or sensitive subscriber data.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Dialog open={mcpDialogOpen} onOpenChange={setMcpDialogOpen}>
        <DialogContent className="max-h-[90vh] w-[calc(100vw-1rem)] max-w-2xl overflow-y-auto sm:w-full">
          <DialogHeader><DialogTitle>{editingMcp ? "Edit private MCP client" : "Create private MCP client"}</DialogTitle><DialogDescription>Bind this OAuth client to one Owner-owned ACP policy key. Only permissions granted to that key can be selected.</DialogDescription></DialogHeader>
          {editingMcp ? (() => {
            const keyId =
              editingMcp.acpApiKeyId ??
              editingMcp.acp_api_key_id ??
              editingMcp.acp_key_id ??
              "";
            const key = apiKeys.find((candidate) => candidate.id === keyId);
            const redirects = editingMcp.redirectUris ?? editingMcp.redirect_uris ?? [];
            return <div className="space-y-4">
              <div className="space-y-2"><Label htmlFor="mcp-edit-name">Client name</Label><Input id="mcp-edit-name" value={editingMcp.name} onChange={(event) => setEditingMcp({ ...editingMcp, name: event.target.value })} data-testid="input-edit-mcp-name" /></div>
              <div className="space-y-2"><Label>Redirect URIs</Label>{redirects.map((uri, index) => <div className="flex gap-2" key={`${index}-${uri}`}><Input value={uri} onChange={(event) => setEditingMcp({ ...editingMcp, redirectUris: redirects.map((item, itemIndex) => itemIndex === index ? event.target.value : item) })} data-testid={`input-edit-mcp-redirect-${index}`} /><Button variant="ghost" size="icon" onClick={() => setEditingMcp({ ...editingMcp, redirectUris: redirects.filter((_, itemIndex) => itemIndex !== index) })} disabled={redirects.length <= 1}><Trash2 className="h-4 w-4" /></Button></div>)}</div>
              <div className="space-y-2"><Label>Backing ACP key</Label><div className="rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="display-edit-mcp-key">{key ? `${key.name} · ${key.keyPrefix}` : "Backing key unavailable"}</div><p className="text-xs text-muted-foreground">The backing key is fixed for this client. Create a new client to change it.</p></div>
              <div className="space-y-2"><Label>Granted MCP scopes</Label><div className="grid gap-2 sm:grid-cols-2">{MCP_SCOPE_OPTIONS.filter((permission) => key?.permissions?.includes(permission)).map((permission) => <label key={permission} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editingMcp.scopes.includes(permission)} onChange={(event) => setEditingMcp({ ...editingMcp, scopes: event.target.checked ? [...editingMcp.scopes, permission] : editingMcp.scopes.filter((item) => item !== permission) })} data-testid={`checkbox-edit-mcp-scope-${permission.replace(":", "-")}`} />{permission}</label>)}</div></div>
              <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Changing grants or redirects revokes active tokens and requires reconnection.</p>
              <DialogFooter><Button variant="outline" onClick={() => { setEditingMcp(null); setMcpDialogOpen(false); }}>Cancel</Button><Button onClick={() => updateMcpMutation.mutate(editingMcp)} disabled={updateMcpMutation.isPending || !editingMcp.name.trim() || !keyId || !editingMcp.scopes.length || !redirects.every((uri) => uri.trim())}>{updateMcpMutation.isPending ? "Saving…" : "Save changes"}</Button></DialogFooter>
            </div>;
          })() : <div className="space-y-4">
            <div className="space-y-2"><Label htmlFor="mcp-name">Client name</Label><Input id="mcp-name" value={mcpName} onChange={(event) => setMcpName(event.target.value)} placeholder="ChatGPT Enterprise production" data-testid="input-mcp-client-name" /></div>
            <div className="space-y-2"><Label>Redirect URI</Label>{mcpRedirects.map((uri, index) => <div className="flex gap-2" key={index}><Input value={uri} onChange={(event) => setMcpRedirects((items) => items.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} placeholder="https://chatgpt.com/..." data-testid={`input-mcp-redirect-${index}`} /><Button variant="ghost" size="icon" onClick={() => setMcpRedirects((items) => items.filter((_, itemIndex) => itemIndex !== index))} disabled={mcpRedirects.length <= 1}><Trash2 className="h-4 w-4" /></Button></div>)}<Button variant="outline" size="sm" onClick={() => setMcpRedirects((items) => items.length < 10 ? [...items, ""] : items)} disabled={mcpRedirects.length >= 10} data-testid="button-add-mcp-redirect"><Plus className="mr-2 h-4 w-4" />Add redirect URI</Button></div>
            <div className="space-y-2"><Label>Backing ACP key</Label><Select value={mcpKeyId} onValueChange={(value) => { setMcpKeyId(value); setMcpScopes([]); }}><SelectTrigger data-testid="select-mcp-key"><SelectValue placeholder="Choose an active Owner key" /></SelectTrigger><SelectContent>{apiKeys.filter((key) => key.isActive).map((key) => <SelectItem key={key.id} value={key.id}>{key.name} · {key.keyPrefix}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-2"><Label>Scopes</Label><p className="text-xs text-muted-foreground">Only exact permissions currently granted to the selected ACP key are available.</p><div className="grid gap-2 sm:grid-cols-2">{mcpPermissionOptions.map((permission) => <label key={permission} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mcpScopes.includes(permission)} onChange={(event) => setMcpScopes((items) => event.target.checked ? [...items, permission] : items.filter((item) => item !== permission))} data-testid={`checkbox-mcp-scope-${permission.replace(":", "-")}`} />{permission}</label>)}</div></div>
            <div className="flex items-center justify-between rounded-lg border p-3"><div><Label htmlFor="mcp-confidential">Confidential client</Label><p className="text-xs text-muted-foreground">On by default; the server generates a client secret.</p></div><Switch id="mcp-confidential" checked={mcpConfidential} onCheckedChange={setMcpConfidential} data-testid="switch-mcp-confidential" /></div>
            <DialogFooter><Button variant="outline" onClick={() => setMcpDialogOpen(false)}>Cancel</Button><Button onClick={() => createMcpMutation.mutate()} disabled={createMcpMutation.isPending || !mcpName.trim() || !mcpKeyId || !mcpScopes.length || !mcpRedirects.every((uri) => uri.trim())}>{createMcpMutation.isPending ? "Creating…" : "Create client"}</Button></DialogFooter>
          </div>}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(mcpCredentials)} onOpenChange={() => undefined}>
        <DialogContent className="max-w-lg" data-testid="mcp-credentials-dialog" onEscapeKeyDown={(event) => event.preventDefault()} onInteractOutside={(event) => event.preventDefault()}><DialogHeader><DialogTitle>Store these one-time credentials</DialogTitle><DialogDescription>The secret cannot be recovered. Store it in ChatGPT Enterprise before closing this dialog. It was not saved in browser storage, the URL, or the query cache.</DialogDescription></DialogHeader>
          <div className="space-y-3">{mcpCredentials && [["Client ID", mcpCredentials.clientId], ...(mcpCredentials.secret ? [["Client secret", mcpCredentials.secret]] : [])].map(([label, value]) => <div key={label} className="space-y-1"><Label>{label}</Label><div className="flex gap-2"><Input readOnly value={value} className="font-mono text-xs" data-testid={`input-mcp-credential-${label.toLowerCase().replace(" ", "-")}`} /><Button variant="outline" size="icon" onClick={() => copyToClipboard(value, label)}><Copy className="h-4 w-4" /></Button></div></div>)}{mcpCredentials && !mcpCredentials.secret && <p className="text-sm text-muted-foreground">This is a public client, so no secret was generated.</p>}</div>
          <DialogFooter><Button onClick={() => setMcpCredentials(null)} data-testid="button-close-mcp-credentials">I stored the credentials</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(mcpRevokeTarget)} onOpenChange={(open) => !open && setMcpRevokeTarget(null)}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Revoke MCP client?</AlertDialogTitle><AlertDialogDescription>This permanently disables {mcpRevokeTarget?.name}, revokes its active tokens, and requires a new connection.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction className="bg-destructive text-destructive-foreground" onClick={() => mcpRevokeTarget && revokeMcpMutation.mutate(mcpRevokeTarget.id)}>Revoke client</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>

      <Dialog open={createDialogOpen} onOpenChange={handleCreateDialogChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create API Key</DialogTitle>
            <DialogDescription>
              Generate a new API key for your AI assistant integration.
            </DialogDescription>
          </DialogHeader>
          {!generatedKey ? (
            <>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="keyName">Key Name</Label>
                  <Input
                    id="keyName"
                    placeholder="e.g., ChatGPT Production"
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                  />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setCreateDialogOpen(false)}>
                  Cancel
                </Button>
                <Button onClick={handleCreateKey} disabled={createKeyMutation.isPending}>
                  {createKeyMutation.isPending ? "Creating..." : "Create Key"}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <div className="space-y-4 py-4">
                <div className="flex items-center gap-2 text-green-600 mb-4">
                  <CheckCircle2 className="h-5 w-5" />
                  <span className="font-medium">API Key Created Successfully!</span>
                </div>
                <div className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
                  <p className="text-sm text-yellow-800 mb-2">
                    <strong>Important:</strong> Copy this key now. You won't be able to see it again!
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 text-sm bg-background p-2 rounded border font-mono break-all">
                      {generatedKey}
                    </code>
                    <Button
                      size="icon"
                      variant="outline"
                      aria-label="Copy API key"
                      onClick={() => void copyToClipboard(generatedKey, "API key")}
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <div className="space-y-3 rounded-lg border bg-muted/50 p-4">
                  <div>
                    <h3 className="font-medium">ChatGPT Actions setup</h3>
                    <p className="text-sm text-muted-foreground">
                      Import this HTTPS schema URL, then set API Key authentication with Bearer auth. The value is the key above.
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="acp-schema-url">OpenAPI import URL</Label>
                    <div className="flex items-center gap-2">
                      <Input id="acp-schema-url" value={openApiSchemaUrl} readOnly className="font-mono text-xs" />
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label="Copy OpenAPI import URL"
                        onClick={() => void copyToClipboard(openApiSchemaUrl, "OpenAPI import URL")}
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                    {schemaStatus === "checking" && (
                      <p className="text-xs text-muted-foreground" role="status">Checking that the import URL is available…</p>
                    )}
                    {schemaStatus === "ready" && (
                      <p className="text-xs text-green-700" role="status">Schema is available and uses Bearer authentication.</p>
                    )}
                    {schemaStatus === "error" && (
                      <p className="flex gap-1.5 text-xs text-destructive" role="alert">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        Schema could not be fetched: {schemaError}
                      </p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="acp-setup-package">Ready-to-paste setup and instructions</Label>
                    <Textarea
                      id="acp-setup-package"
                      value={setupPackage ?? ""}
                      readOnly
                      className="min-h-56 font-mono text-xs"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label="Copy ChatGPT Actions setup package"
                      onClick={() => setupPackage && void copyToClipboard(setupPackage, "ChatGPT Actions setup package")}
                    >
                      <Copy className="mr-2 h-4 w-4" />
                      Copy setup package
                    </Button>
                  </div>
                </div>
                <p className="sr-only" aria-live="polite">
                  {schemaStatus === "error" ? "Schema check failed." : ""}
                </p>
              </div>
              <DialogFooter>
                <Button onClick={() => handleCreateDialogChange(false)}>
                  Done
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(detailsKeyId)} onOpenChange={(open) => !open && setDetailsKeyId(null)}>
        <DialogContent className="max-h-[90vh] w-[calc(100vw-1rem)] max-w-3xl overflow-y-auto sm:w-full">
          <DialogHeader>
            <DialogTitle>ACP key details</DialogTitle>
            <DialogDescription>
              Safe metadata and setup material regenerated from this key's current permissions.
            </DialogDescription>
          </DialogHeader>
          {keyDetailsLoading ? (
            <p className="py-8 text-center text-muted-foreground">Loading key details…</p>
          ) : keyDetailsError || !keyDetails ? (
            <p className="py-8 text-center text-destructive" role="alert">
              Key details could not be loaded. Owner access is required.
            </p>
          ) : (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-3 rounded-lg border p-4 sm:grid-cols-2">
                <div><p className="text-xs text-muted-foreground">Name</p><p className="font-medium">{keyDetails.name}</p></div>
                <div><p className="text-xs text-muted-foreground">State</p><Badge variant={keyDetails.isActive ? "default" : "secondary"}>{keyDetails.isActive ? "Active" : "Revoked"}</Badge></div>
                <div><p className="text-xs text-muted-foreground">Masked key</p><p className="break-all font-mono text-sm">{keyDetails.maskedKey}</p></div>
                <div><p className="text-xs text-muted-foreground">Rate limit</p><p>{keyDetails.rateLimit}/hour</p></div>
                <div><p className="text-xs text-muted-foreground">Created</p><p>{new Date(keyDetails.createdAt).toLocaleString()}</p></div>
                <div><p className="text-xs text-muted-foreground">Expires</p><p>{keyDetails.expiresAt ? new Date(keyDetails.expiresAt).toLocaleString() : "Never"}</p></div>
                <div><p className="text-xs text-muted-foreground">Last used</p><p>{keyDetails.lastUsedAt ? new Date(keyDetails.lastUsedAt).toLocaleString() : "Never"}</p></div>
              </div>

              <div className="space-y-2">
                <Label>Current permissions and grants</Label>
                <div className="flex flex-wrap gap-2">
                  {keyDetails.permissions.length
                    ? keyDetails.permissions.map((permission) => <Badge key={permission} variant="outline">{permission}</Badge>)
                    : <span className="text-sm text-muted-foreground">No permissions granted</span>}
                </div>
                <p className="text-sm">Invitations: <strong>{keyDetails.invitationGranted ? "Granted" : "Not granted"}</strong></p>
                <p className="text-sm">Direct activation: <strong>{keyDetails.activationGranted ? "Granted" : "Not granted"}</strong></p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="acp-details-openapi-url">Live OpenAPI schema</Label>
                <Input id="acp-details-openapi-url" value={keyDetails.openApiUrl} readOnly className="font-mono text-xs" />
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => void copyOpenApiSchema(keyDetails)}>
                    <Copy className="mr-2 h-4 w-4" />Copy schema
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void downloadOpenApiSchema(keyDetails)}>
                    <Download className="mr-2 h-4 w-4" />Download schema
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="acp-key-details-guide">Current setup and activation instructions</Label>
                <Textarea id="acp-key-details-guide" value={keyDetails.setupGuide} readOnly className="min-h-72 font-mono text-xs" />
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => void copyToClipboard(keyDetails.setupGuide, "Setup instructions")}>
                    <Copy className="mr-2 h-4 w-4" />Copy instructions
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => downloadText(keyDetails.setupGuide, `oxio-acp-${keyDetails.keyPrefix}-setup.txt`, "text/plain;charset=utf-8")}
                  >
                    <Download className="mr-2 h-4 w-4" />Download instructions
                  </Button>
                </div>
              </div>

              <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                <p className="font-medium">The original API key cannot be recovered.</p>
                <p>If the saved secret is lost, revoke this key before creating a replacement so unexplained active credentials are not left behind.</p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button onClick={() => setDetailsKeyId(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!keyToDelete} onOpenChange={() => setKeyToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete API Key</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{keyToDelete?.name}"? This action cannot be undone and will immediately revoke access for any AI assistants using this key.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={() => keyToDelete && deleteKeyMutation.mutate(keyToDelete.id)}
            >
              Delete Key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
