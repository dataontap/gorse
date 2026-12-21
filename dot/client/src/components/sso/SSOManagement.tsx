import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { 
  Key, 
  Shield, 
  Users, 
  Settings, 
  Plus, 
  Trash2, 
  Edit, 
  Eye,
  Activity,
  CheckCircle,
  AlertCircle,
  Clock,
  Building2,
  FileKey,
  Link2
} from "lucide-react";
import { Link } from "wouter";
import { TenantWizard } from "./TenantWizard";
import { TenantDetails } from "./TenantDetails";

interface EnterpriseTenant {
  id: string;
  tenantName: string;
  domainName: string;
  protocol: string;
  status: string;
  scimEnabled: boolean;
  lastSsoLoginAt: string | null;
  createdAt: string;
}

interface IdpTemplate {
  id: string;
  providerName: string;
  displayName: string;
  protocols: string[];
  scimSupported: boolean;
}

interface SsoAnalytics {
  totalLogins: number;
  successfulLogins: number;
  failedLogins: number;
  uniqueUsers: number;
  scimOperations: number;
}

const statusColors: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  configuring: "bg-blue-100 text-blue-800",
  testing: "bg-purple-100 text-purple-800",
  active: "bg-green-100 text-green-800",
  suspended: "bg-red-100 text-red-800",
};

const statusIcons: Record<string, React.ReactNode> = {
  pending: <Clock className="h-3 w-3" />,
  configuring: <Settings className="h-3 w-3" />,
  testing: <Activity className="h-3 w-3" />,
  active: <CheckCircle className="h-3 w-3" />,
  suspended: <AlertCircle className="h-3 w-3" />,
};

export function SSOManagement() {
  const { toast } = useToast();
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const [selectedTenant, setSelectedTenant] = useState<EnterpriseTenant | null>(null);
  const [activeTab, setActiveTab] = useState("tenants");

  const { data: tenants = [], isLoading: tenantsLoading } = useQuery<EnterpriseTenant[]>({
    queryKey: ["/api/admin/sso/tenants"],
  });

  const { data: templates = [] } = useQuery<IdpTemplate[]>({
    queryKey: ["/api/admin/sso/idp-templates"],
  });

  const { data: analytics } = useQuery<SsoAnalytics>({
    queryKey: ["/api/admin/sso/analytics"],
  });

  const deleteTenantMutation = useMutation({
    mutationFn: async (tenantId: string) => {
      await apiRequest("DELETE", `/api/admin/sso/tenants/${tenantId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/sso/tenants"] });
      toast({
        title: "Tenant Deleted",
        description: "The SSO tenant has been removed successfully.",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to delete tenant",
        variant: "destructive",
      });
    },
  });

  const handleDeleteTenant = (tenant: EnterpriseTenant) => {
    if (confirm(`Are you sure you want to delete the SSO tenant "${tenant.tenantName}"? This action cannot be undone.`)) {
      deleteTenantMutation.mutate(tenant.id);
    }
  };

  const activeTenants = tenants.filter(t => t.status === "active").length;
  const pendingTenants = tenants.filter(t => t.status === "pending" || t.status === "configuring").length;

  return (
    <Card className="mb-6 w-full overflow-hidden">
      <CardHeader className="overflow-hidden">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 bg-gradient-to-br from-indigo-500 to-purple-500 rounded-lg shrink-0">
              <Key className="h-5 w-5 text-white" />
            </div>
            <div className="min-w-0">
              <CardTitle className="truncate">SSO Management</CardTitle>
              <CardDescription className="truncate">
                Configure enterprise Single Sign-On for your clients
              </CardDescription>
            </div>
          </div>
          <div className="flex w-full sm:w-auto flex-col sm:flex-row gap-2 shrink-0">
            <Button asChild variant="outline" className="w-full sm:w-auto shrink-0">
              <Link href="/admin/sso">
                <Link2 className="h-4 w-4 sm:mr-2" />
                <span>Open SSO Page</span>
              </Link>
            </Button>
            <Dialog open={isWizardOpen} onOpenChange={setIsWizardOpen}>
              <DialogTrigger asChild>
                <Button className="w-full sm:w-auto bg-gradient-to-r from-indigo-500 to-purple-500 hover:from-indigo-600 hover:to-purple-600 shrink-0">
                  <Plus className="h-4 w-4 sm:mr-2" />
                  <span className="hidden sm:inline">Add SSO Tenant</span>
                  <span className="sm:hidden">Add Tenant</span>
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>Configure SSO Tenant</DialogTitle>
                  <DialogDescription>
                    Set up enterprise Single Sign-On for a new organization
                  </DialogDescription>
                </DialogHeader>
                <TenantWizard 
                  templates={templates} 
                  onComplete={() => {
                    setIsWizardOpen(false);
                    queryClient.invalidateQueries({ queryKey: ["/api/admin/sso/tenants"] });
                  }}
                />
              </DialogContent>
            </Dialog>
          </div>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <div
          className="mb-6 rounded-lg border border-amber-300/70 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
          data-testid="sso-migration-notice"
        >
          <p className="font-semibold">Browser sign-in has moved to the managed identity provider.</p>
          <p className="mt-1">
            The SAML/OIDC endpoints listed here no longer start application sessions; people who reach them are sent to
            the new sign-in screen. Tenant records stay as the source of truth for organization assignment, and SCIM
            provisioning keeps its own bearer-token authentication. Enterprise connections for each organization must be
            configured in the identity provider before their old sign-in path is relied on — see
            <span className="font-mono"> docs/auth-clerk-cutover.md</span>.
          </p>
        </div>
        <div className="grid gap-4 grid-cols-2 md:grid-cols-4 mb-6">
          <div className="bg-gradient-to-br from-indigo-50 to-purple-50 dark:from-indigo-950 dark:to-purple-950 rounded-lg p-3 sm:p-4">
            <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400 mb-1">
              <Building2 className="h-3 w-3 sm:h-4 w-4 shrink-0" />
              <span className="text-[10px] sm:text-sm font-medium truncate">Total</span>
            </div>
            <p className="text-lg sm:text-2xl font-bold">{tenants.length}</p>
          </div>
          <div className="bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950 dark:to-emerald-950 rounded-lg p-3 sm:p-4">
            <div className="flex items-center gap-2 text-green-600 dark:text-green-400 mb-1">
              <CheckCircle className="h-3 w-3 sm:h-4 w-4 shrink-0" />
              <span className="text-[10px] sm:text-sm font-medium truncate">Active</span>
            </div>
            <p className="text-lg sm:text-2xl font-bold">{activeTenants}</p>
          </div>
          <div className="bg-gradient-to-br from-yellow-50 to-orange-50 dark:from-yellow-950 dark:to-orange-950 rounded-lg p-3 sm:p-4">
            <div className="flex items-center gap-2 text-yellow-600 dark:text-yellow-400 mb-1">
              <Clock className="h-3 w-3 sm:h-4 w-4 shrink-0" />
              <span className="text-[10px] sm:text-sm font-medium truncate">Pending</span>
            </div>
            <p className="text-lg sm:text-2xl font-bold">{pendingTenants}</p>
          </div>
          <div className="bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-950 dark:to-cyan-950 rounded-lg p-3 sm:p-4">
            <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400 mb-1">
              <Activity className="h-3 w-3 sm:h-4 w-4 shrink-0" />
              <span className="text-[10px] sm:text-sm font-medium truncate">Logins</span>
            </div>
            <p className="text-lg sm:text-2xl font-bold">{analytics?.successfulLogins || 0}</p>
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="mb-4 w-full justify-start overflow-x-auto">
            <TabsTrigger value="tenants" className="shrink-0">
              <Building2 className="h-4 w-4 mr-2" />
              Tenants
            </TabsTrigger>
            <TabsTrigger value="analytics" className="shrink-0">
              <Activity className="h-4 w-4 mr-2" />
              Analytics
            </TabsTrigger>
          </TabsList>

          <TabsContent value="tenants" className="min-w-0">
            {tenantsLoading ? (
              <div className="text-center py-8 text-muted-foreground">Loading tenants...</div>
            ) : tenants.length === 0 ? (
              <div className="text-center py-8">
                <Shield className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
                <h3 className="text-lg font-medium mb-1">No SSO Tenants Configured</h3>
                <p className="text-muted-foreground mb-4 text-sm">
                  Add your first enterprise SSO tenant to enable Single Sign-On for your clients.
                </p>
                <Button onClick={() => setIsWizardOpen(true)}>
                  <Plus className="h-4 w-4 mr-2" />
                  Add SSO Tenant
                </Button>
              </div>
            ) : (
              <div className="border rounded-lg overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[120px]">Tenant</TableHead>
                      <TableHead className="min-w-[120px]">Domain</TableHead>
                      <TableHead>Protocol</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>SCIM</TableHead>
                      <TableHead>Last Login</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tenants.map((tenant) => (
                      <TableRow key={tenant.id}>
                        <TableCell className="font-medium truncate max-w-[150px]">{tenant.tenantName}</TableCell>
                        <TableCell className="text-muted-foreground truncate max-w-[150px]">{tenant.domainName}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="whitespace-nowrap">{tenant.protocol}</Badge>
                        </TableCell>
                        <TableCell>
                          <Badge className={`${statusColors[tenant.status]} flex items-center gap-1 w-fit whitespace-nowrap`}>
                            {statusIcons[tenant.status]}
                            {tenant.status}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {tenant.scimEnabled ? (
                            <Badge variant="secondary" className="bg-green-100 text-green-800 whitespace-nowrap">
                              <Users className="h-3 w-3 mr-1" />
                              Enabled
                            </Badge>
                          ) : (
                            <span className="text-muted-foreground text-sm">-</span>
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                          {tenant.lastSsoLoginAt 
                            ? new Date(tenant.lastSsoLoginAt).toLocaleDateString()
                            : "Never"
                          }
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 w-8 p-0"
                              onClick={() => setSelectedTenant(tenant)}
                            >
                              <Eye className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 w-8 p-0"
                              onClick={() => setSelectedTenant(tenant)}
                            >
                              <Edit className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 w-8 p-0 text-red-600 hover:text-red-700 hover:bg-red-50"
                              onClick={() => handleDeleteTenant(tenant)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="analytics">
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">
                    Total Login Attempts
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-bold">{analytics?.totalLogins || 0}</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">
                    Successful Logins
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-bold text-green-600">{analytics?.successfulLogins || 0}</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">
                    Failed Logins
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-bold text-red-600">{analytics?.failedLogins || 0}</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">
                    Unique Users
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-bold">{analytics?.uniqueUsers || 0}</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">
                    SCIM Operations
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-bold">{analytics?.scimOperations || 0}</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">
                    Success Rate
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-bold">
                    {analytics?.totalLogins 
                      ? Math.round((analytics.successfulLogins / analytics.totalLogins) * 100)
                      : 0}%
                  </p>
                </CardContent>
              </Card>
            </div>
          </TabsContent>
        </Tabs>

        {selectedTenant && (
          <Dialog open={!!selectedTenant} onOpenChange={() => setSelectedTenant(null)}>
            <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>{selectedTenant.tenantName}</DialogTitle>
                <DialogDescription>
                  Manage SSO configuration for {selectedTenant.domainName}
                </DialogDescription>
              </DialogHeader>
              <TenantDetails 
                tenantId={selectedTenant.id} 
                onUpdate={() => {
                  queryClient.invalidateQueries({ queryKey: ["/api/admin/sso/tenants"] });
                }}
              />
            </DialogContent>
          </Dialog>
        )}
      </CardContent>
    </Card>
  );
}
