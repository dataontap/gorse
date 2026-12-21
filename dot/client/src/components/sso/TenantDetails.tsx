import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import {
  Copy,
  Download,
  Key,
  RefreshCw,
  Shield,
  FileKey,
  Link2,
  Settings,
  Activity,
  Users,
  Trash2,
  Plus,
  Edit,
} from "lucide-react";

interface TenantDetailsProps {
  tenantId: string;
  onUpdate: () => void;
}

interface Certificate {
  id: string;
  certificateType: string;
  certificatePurpose: string;
  thumbprint: string;
  subject: string;
  validFrom: string;
  validTo: string;
  isActive: boolean;
  isPrimary: boolean;
}

interface AttributeMapping {
  id: string;
  externalAttribute: string;
  internalField: string;
  transformStrategy: string;
  isRequired: boolean;
}

interface AuditEvent {
  id: string;
  eventType: string;
  eventCategory: string;
  status: string;
  actorEmail: string;
  occurredAt: string;
  metadata: any;
}

export function TenantDetails({ tenantId, onUpdate }: TenantDetailsProps) {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("overview");

  const [isEditing, setIsEditing] = useState(false);
  const [editedTenant, setEditedTenant] = useState<any>(null);

  const { data: tenant, isLoading } = useQuery({
    queryKey: ["/api/admin/sso/tenants", tenantId],
    queryFn: async () => {
      const res = await fetch(`/api/admin/sso/tenants/${tenantId}`);
      const data = await res.json();
      setEditedTenant(data);
      return data;
    },
  });

  const { data: certificates = [] } = useQuery<Certificate[]>({
    queryKey: ["/api/admin/sso/tenants", tenantId, "certificates"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/sso/tenants/${tenantId}/certificates`);
      return res.json();
    },
  });

  const { data: mappings = [] } = useQuery<AttributeMapping[]>({
    queryKey: ["/api/admin/sso/tenants", tenantId, "mappings"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/sso/tenants/${tenantId}/mappings`);
      return res.json();
    },
  });

  const { data: auditLogs } = useQuery<{ events: AuditEvent[]; total: number }>({
    queryKey: ["/api/admin/sso/audit-logs", { tenantId }],
    queryFn: async () => {
      const res = await fetch(`/api/admin/sso/audit-logs?tenantId=${tenantId}&limit=20`);
      return res.json();
    },
  });

  const generateCertMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/sso/tenants/${tenantId}/certificates/generate`, {
        certificateType: "signing",
        keySize: 4096,
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/sso/tenants", tenantId, "certificates"] });
      toast({
        title: "Certificate Generated",
        description: "A new signing certificate has been created.",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to generate certificate",
        variant: "destructive",
      });
    },
  });

  const rotateScimTokenMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/sso/tenants/${tenantId}/rotate-scim-token`);
      return res.json();
    },
    onSuccess: (data) => {
      navigator.clipboard.writeText(data.token);
      toast({
        title: "SCIM Token Generated",
        description: "The new token has been copied to your clipboard. Save it securely!",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to rotate SCIM token",
        variant: "destructive",
      });
    },
  });

  const updateTenantMutation = useMutation({
    mutationFn: async (data: any) => {
      await apiRequest("PATCH", `/api/admin/sso/tenants/${tenantId}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/sso/tenants", tenantId] });
      onUpdate();
      setIsEditing(false);
      toast({
        title: "Tenant Updated",
        description: "SSO configuration has been updated.",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to update tenant",
        variant: "destructive",
      });
    },
  });

  const handleSave = () => {
    updateTenantMutation.mutate(editedTenant);
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast({
      title: "Copied!",
      description: `${label} copied to clipboard.`,
    });
  };

  if (isLoading || !tenant) {
    return <div className="text-center py-8">Loading tenant details...</div>;
  }

  const baseUrl = window.location.origin;
  const spMetadataUrl = `${baseUrl}/api/sso/${tenant.metadataUrlSlug}/saml/metadata`;
  const acsUrl = `${baseUrl}/api/sso/${tenant.metadataUrlSlug}/saml/acs`;
  const sloUrl = `${baseUrl}/api/sso/${tenant.metadataUrlSlug}/saml/slo`;
  const scimEndpoint = `${baseUrl}/api/scim/v2/${tenant.metadataUrlSlug}`;

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab}>
      <TabsList className="mb-4">
        <TabsTrigger value="overview">Overview</TabsTrigger>
        <TabsTrigger value="endpoints">Endpoints</TabsTrigger>
        <TabsTrigger value="certificates">Certificates</TabsTrigger>
        <TabsTrigger value="mappings">Attribute Mappings</TabsTrigger>
        <TabsTrigger value="scim">SCIM</TabsTrigger>
        <TabsTrigger value="logs">Audit Logs</TabsTrigger>
      </TabsList>

      <div className="flex justify-end mb-4">
        {isEditing ? (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => {
              setIsEditing(false);
              setEditedTenant(tenant);
            }}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSave} disabled={updateTenantMutation.isPending}>
              {updateTenantMutation.isPending ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setIsEditing(true)}>
            <Edit className="h-4 w-4 mr-2" />
            Edit Configuration
          </Button>
        )}
      </div>

      <TabsContent value="overview" className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-muted-foreground">Status</Label>
            <div className="mt-1">
              <Badge variant={tenant.status === "active" ? "default" : "secondary"}>
                {tenant.status}
              </Badge>
            </div>
          </div>
          <div>
            <Label className="text-muted-foreground">Protocol</Label>
            <div className="mt-1">
              <Badge variant="outline">{tenant.protocol}</Badge>
            </div>
          </div>
          <div>
            <Label className="text-muted-foreground">Tenant Name</Label>
            {isEditing ? (
              <Input 
                value={editedTenant?.tenantName || ""} 
                onChange={(e) => setEditedTenant({ ...editedTenant, tenantName: e.target.value })}
                className="mt-1"
              />
            ) : (
              <p className="font-medium">{tenant.tenantName}</p>
            )}
          </div>
          <div>
            <Label className="text-muted-foreground">Domain</Label>
            {isEditing ? (
              <Input 
                value={editedTenant?.domainName || ""} 
                onChange={(e) => setEditedTenant({ ...editedTenant, domainName: e.target.value })}
                className="mt-1"
              />
            ) : (
              <p className="font-medium">{tenant.domainName}</p>
            )}
          </div>
          <div>
            <Label className="text-muted-foreground">Session Timeout (hrs)</Label>
            {isEditing ? (
              <Input 
                type="number"
                value={editedTenant?.sessionTimeoutHrs || ""} 
                onChange={(e) => setEditedTenant({ ...editedTenant, sessionTimeoutHrs: parseInt(e.target.value) })}
                className="mt-1"
              />
            ) : (
              <p className="font-medium">{tenant.sessionTimeoutHrs} hours</p>
            )}
          </div>
          <div>
            <Label className="text-muted-foreground">Idle Timeout (mins)</Label>
            {isEditing ? (
              <Input 
                type="number"
                value={editedTenant?.idleTimeoutMins || ""} 
                onChange={(e) => setEditedTenant({ ...editedTenant, idleTimeoutMins: parseInt(e.target.value) })}
                className="mt-1"
              />
            ) : (
              <p className="font-medium">{tenant.idleTimeoutMins} minutes</p>
            )}
          </div>
          <div>
            <Label className="text-muted-foreground">SCIM Provisioning</Label>
            <div className="mt-1">
              <Badge variant={tenant.scimEnabled ? "default" : "secondary"}>
                {tenant.scimEnabled ? "Enabled" : "Disabled"}
              </Badge>
            </div>
          </div>
        </div>
        
        {isEditing && (
          <Card className="mt-4">
            <CardHeader className="py-3">
              <CardTitle className="text-sm">Identity Provider Configuration</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 py-3">
              <div>
                <Label>IdP Entity ID</Label>
                <Input 
                  value={editedTenant?.idpEntityId || ""} 
                  onChange={(e) => setEditedTenant({ ...editedTenant, idpEntityId: e.target.value })}
                  className="mt-1 font-mono text-sm"
                />
              </div>
              <div>
                <Label>IdP SSO URL</Label>
                <Input 
                  value={editedTenant?.idpSsoUrl || ""} 
                  onChange={(e) => setEditedTenant({ ...editedTenant, idpSsoUrl: e.target.value })}
                  className="mt-1 font-mono text-sm"
                />
              </div>
              <div>
                <Label>IdP SLO URL</Label>
                <Input 
                  value={editedTenant?.idpSloUrl || ""} 
                  onChange={(e) => setEditedTenant({ ...editedTenant, idpSloUrl: e.target.value })}
                  className="mt-1 font-mono text-sm"
                />
              </div>
              <div>
                <Label>IdP Metadata XML</Label>
                <Textarea 
                  value={editedTenant?.idpMetadataXml || ""} 
                  onChange={(e) => setEditedTenant({ ...editedTenant, idpMetadataXml: e.target.value })}
                  className="mt-1 font-mono text-xs h-32"
                />
              </div>
            </CardContent>
          </Card>
        )}

        <div className="pt-4 border-t">
          <div className="flex items-center justify-between">
            <div>
              <Label>Active Status</Label>
              <p className="text-xs text-muted-foreground">Toggle to enable or disable SSO for this tenant</p>
            </div>
            <Switch
              checked={tenant.status === "active"}
              onCheckedChange={(checked) => 
                updateTenantMutation.mutate({ status: checked ? "active" : "suspended" })
              }
            />
          </div>
        </div>
      </TabsContent>

      <TabsContent value="endpoints" className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Service Provider Endpoints</CardTitle>
            <CardDescription>
              Configure these endpoints in your Identity Provider
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label className="text-muted-foreground">SP Entity ID</Label>
              <div className="flex items-center gap-2 mt-1">
                <Input value={tenant.spEntityId} readOnly className="font-mono text-sm" />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => copyToClipboard(tenant.spEntityId, "Entity ID")}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div>
              <Label className="text-muted-foreground">SP Metadata URL</Label>
              <div className="flex items-center gap-2 mt-1">
                <Input value={spMetadataUrl} readOnly className="font-mono text-sm" />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => copyToClipboard(spMetadataUrl, "Metadata URL")}
                >
                  <Copy className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="icon" asChild>
                  <a href={spMetadataUrl} download>
                    <Download className="h-4 w-4" />
                  </a>
                </Button>
              </div>
            </div>
            <div>
              <Label className="text-muted-foreground">Assertion Consumer Service (ACS) URL</Label>
              <div className="flex items-center gap-2 mt-1">
                <Input value={acsUrl} readOnly className="font-mono text-sm" />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => copyToClipboard(acsUrl, "ACS URL")}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div>
              <Label className="text-muted-foreground">Single Logout Service (SLO) URL</Label>
              <div className="flex items-center gap-2 mt-1">
                <Input value={sloUrl} readOnly className="font-mono text-sm" />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => copyToClipboard(sloUrl, "SLO URL")}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="certificates" className="space-y-4">
        <div className="flex justify-between items-center mb-4">
          <div>
            <h3 className="text-lg font-medium">Certificates</h3>
            <p className="text-sm text-muted-foreground">
              Manage signing and encryption certificates
            </p>
          </div>
          <Button onClick={() => generateCertMutation.mutate()} disabled={generateCertMutation.isPending}>
            <Plus className="h-4 w-4 mr-2" />
            Generate New Certificate
          </Button>
        </div>
        {certificates.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            No certificates configured. Generate a new certificate to enable signed assertions.
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Thumbprint</TableHead>
                <TableHead>Valid Until</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {certificates.map((cert) => (
                <TableRow key={cert.id}>
                  <TableCell className="font-medium">{cert.certificateType}</TableCell>
                  <TableCell className="font-mono text-sm">
                    {cert.thumbprint.substring(0, 20)}...
                  </TableCell>
                  <TableCell>
                    {new Date(cert.validTo).toLocaleDateString()}
                  </TableCell>
                  <TableCell>
                    <Badge variant={cert.isActive ? "default" : "secondary"}>
                      {cert.isPrimary ? "Primary" : cert.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TabsContent>

      <TabsContent value="mappings" className="space-y-4">
        <div>
          <h3 className="text-lg font-medium">Attribute Mappings</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Map attributes from your IdP to user fields
          </p>
        </div>
        {mappings.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            No attribute mappings configured. Default mappings will be used.
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>IdP Attribute</TableHead>
                <TableHead>Internal Field</TableHead>
                <TableHead>Transform</TableHead>
                <TableHead>Required</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {mappings.map((mapping) => (
                <TableRow key={mapping.id}>
                  <TableCell className="font-mono text-sm">{mapping.externalAttribute}</TableCell>
                  <TableCell>{mapping.internalField}</TableCell>
                  <TableCell>{mapping.transformStrategy}</TableCell>
                  <TableCell>
                    <Badge variant={mapping.isRequired ? "destructive" : "secondary"}>
                      {mapping.isRequired ? "Yes" : "No"}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TabsContent>

      <TabsContent value="scim" className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">SCIM 2.0 Provisioning</CardTitle>
            <CardDescription>
              Enable automatic user provisioning from your identity provider
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <Label>SCIM Enabled</Label>
                <p className="text-sm text-muted-foreground">
                  Allow your IdP to automatically create and manage users
                </p>
              </div>
              <Switch
                checked={tenant.scimEnabled}
                onCheckedChange={(checked) => 
                  updateTenantMutation.mutate({ scimEnabled: checked })
                }
              />
            </div>
            {tenant.scimEnabled && (
              <>
                <div>
                  <Label className="text-muted-foreground">SCIM Endpoint</Label>
                  <div className="flex items-center gap-2 mt-1">
                    <Input value={scimEndpoint} readOnly className="font-mono text-sm" />
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => copyToClipboard(scimEndpoint, "SCIM Endpoint")}
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <div>
                  <Label className="text-muted-foreground">SCIM Bearer Token</Label>
                  <div className="flex items-center gap-2 mt-1">
                    <Input
                      value={tenant.scimTokenLastRotated 
                        ? `Token created: ${new Date(tenant.scimTokenLastRotated).toLocaleDateString()}`
                        : "No token generated"
                      }
                      readOnly
                      className="text-sm"
                    />
                    <Button
                      variant="outline"
                      onClick={() => rotateScimTokenMutation.mutate()}
                      disabled={rotateScimTokenMutation.isPending}
                    >
                      <RefreshCw className={`h-4 w-4 mr-2 ${rotateScimTokenMutation.isPending ? "animate-spin" : ""}`} />
                      {tenant.scimTokenLastRotated ? "Rotate" : "Generate"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    The token will be copied to your clipboard. Store it securely as it cannot be retrieved later.
                  </p>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="logs" className="space-y-4">
        <div>
          <h3 className="text-lg font-medium">Audit Logs</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Recent SSO activity for this tenant
          </p>
        </div>
        {!auditLogs || auditLogs.events.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            No audit events recorded yet.
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Event</TableHead>
                <TableHead>User</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {auditLogs.events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="font-medium">{event.eventType}</TableCell>
                  <TableCell className="text-muted-foreground">{event.actorEmail || "-"}</TableCell>
                  <TableCell>
                    <Badge variant={event.status === "success" ? "default" : "destructive"}>
                      {event.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">
                    {new Date(event.occurredAt).toLocaleString()}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TabsContent>
    </Tabs>
  );
}
