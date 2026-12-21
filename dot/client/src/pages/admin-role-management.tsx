import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Shield, ShieldCheck, Crown, UserCog, User as UserIcon, Briefcase, ArrowLeft, Check, X, Minus, Info, Eye, LogOut } from "lucide-react";
import { Link, useLocation } from "wouter";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { DecisionRationaleDialog, type DecisionRationale } from "@/components/DecisionRationaleDialog";
import { RoeAgentChat } from "@/components/scoped-agents";
import { BrandAdminAssignments } from "@/components/BrandAdminAssignments";

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
  organizationId?: string | null;
  realRole?: string | null;
  viewAsRole?: "agent" | "user" | "tester" | "partner" | "admin" | "curp" | null;
}

interface OrgOption {
  id: string;
  name: string;
}

type AccessLevel = "full" | "view" | "none";

interface PermissionEntry {
  feature: string;
  description: string;
  owner: AccessLevel;
  admin: AccessLevel;
  user: AccessLevel;
}

const PERMISSION_CATEGORIES: { category: string; permissions: PermissionEntry[] }[] = [
  {
    category: "Dashboard & Navigation",
    permissions: [
      { feature: "Admin Dashboard", description: "Access to the main admin dashboard with system overview", owner: "full", admin: "full", user: "none" },
      { feature: "Network Operations (WNOC)", description: "Real-time wireless network operations center", owner: "full", admin: "full", user: "none" },
      { feature: "Plan Manager (Home)", description: "Access to plan creation and management wizard", owner: "full", admin: "full", user: "full" },
      { feature: "Product Catalog", description: "Browse available service plans and products", owner: "full", admin: "full", user: "full" },
      { feature: "Activity Dashboard", description: "View plan creation activity and leaderboards", owner: "full", admin: "full", user: "full" },
    ],
  },
  {
    category: "Configuration & Management",
    permissions: [
      { feature: "Service Template Gallery", description: "Create and manage base plan service configurations", owner: "full", admin: "full", user: "none" },
      { feature: "Tax Configuration Matrix", description: "Manage communication tax rates and estimations", owner: "full", admin: "full", user: "none" },
      { feature: "Data Usage Configurations", description: "Configure data traffic labels and speed templates", owner: "full", admin: "full", user: "none" },
      { feature: "Carrier Platform Config (ACP)", description: "Configure carrier platform settings", owner: "full", admin: "full", user: "none" },
      { feature: "AI & Secrets Configuration", description: "Manage AI model providers and AWS secrets", owner: "full", admin: "full", user: "none" },
      { feature: "Coverage Data Management", description: "Manage carrier coverage data and maps", owner: "full", admin: "full", user: "none" },
    ],
  },
  {
    category: "Inventory & Devices",
    permissions: [
      { feature: "eSIM Inventory Management", description: "Manage eSIM QR codes and provisioning", owner: "full", admin: "full", user: "none" },
      { feature: "SIM Profile Management", description: "Manage SIM profiles and OTA pushes", owner: "full", admin: "full", user: "none" },
      { feature: "Device Management", description: "Track and manage subscriber devices", owner: "full", admin: "full", user: "none" },
      { feature: "Device Intelligence", description: "Device analytics and term contract tracking", owner: "full", admin: "full", user: "none" },
      { feature: "Phone Number Inventory", description: "Manage MSISDN and phone number pools", owner: "full", admin: "full", user: "none" },
      { feature: "Number Portability", description: "Handle inbound and outbound porting requests", owner: "full", admin: "full", user: "none" },
    ],
  },
  {
    category: "Business & Finance",
    permissions: [
      { feature: "Business Planning", description: "MVNO financial modeling and forecasting", owner: "full", admin: "full", user: "none" },
      { feature: "Supplier Management", description: "Manage IMSI providers and suppliers", owner: "full", admin: "full", user: "none" },
      { feature: "Brand Management", description: "Manage brands and wholesale contracts", owner: "full", admin: "full", user: "none" },
      { feature: "Contract Management", description: "Manage service and wholesale contracts", owner: "full", admin: "full", user: "none" },
      { feature: "Carrier Token Minting", description: "Mint and manage carrier authentication tokens", owner: "full", admin: "full", user: "none" },
    ],
  },
  {
    category: "Users & Groups",
    permissions: [
      { feature: "User Management & CRM", description: "Admin-level user profiles with CRM data", owner: "full", admin: "full", user: "none" },
      { feature: "Group Management", description: "Create and manage user groups", owner: "full", admin: "full", user: "none" },
      { feature: "Invite Management", description: "Send invitations with role assignment", owner: "full", admin: "view", user: "none" },
      { feature: "Role Management", description: "View and manage role permissions", owner: "full", admin: "view", user: "none" },
    ],
  },
  {
    category: "Content & Communication",
    permissions: [
      { feature: "Knowledge Base", description: "Manage help articles and documentation", owner: "full", admin: "full", user: "none" },
      { feature: "Campaigns & Promotions", description: "Create and manage marketing campaigns", owner: "full", admin: "full", user: "none" },
      { feature: "OTA & Cell Broadcast", description: "Over-the-air updates and emergency broadcasts", owner: "full", admin: "full", user: "none" },
      { feature: "Help Center", description: "Access help articles and AI assistant", owner: "full", admin: "full", user: "full" },
    ],
  },
  {
    category: "Security & Compliance",
    permissions: [
      { feature: "Lawful Intercept", description: "Law enforcement intercept request management", owner: "full", admin: "full", user: "none" },
      { feature: "Leave & Privacy Manager", description: "Handle account deletion and opt-out requests", owner: "full", admin: "full", user: "none" },
      { feature: "SSO Configuration", description: "SAML 2.0, OIDC, and SCIM 2.0 settings", owner: "full", admin: "view", user: "none" },
    ],
  },
  {
    category: "Developer & Integration",
    permissions: [
      { feature: "Developers (Dot API)", description: "Developer portal and API key management", owner: "full", admin: "full", user: "none" },
      { feature: "Shopify ACP Sync", description: "Synchronize plans with Shopify", owner: "full", admin: "full", user: "none" },
      { feature: "Stripe ACP Sync", description: "Synchronize plans with Stripe", owner: "full", admin: "full", user: "none" },
    ],
  },
  {
    category: "Agent Access",
    permissions: [
      { feature: "Agent Dashboard", description: "Access to agent-specific workspace and assigned tools", owner: "full", admin: "view", user: "none" },
      { feature: "Agent CRM Actions", description: "View and manage assigned customer records", owner: "full", admin: "view", user: "none" },
      { feature: "Agent Communications", description: "Handle support conversations and operational follow-ups", owner: "full", admin: "view", user: "none" },
    ],
  },
  {
    category: "Owner-Only Access",
    permissions: [
      { feature: "Product Roadmap", description: "Internal product roadmap with Gantt chart", owner: "full", admin: "none", user: "none" },
      { feature: "Ethos", description: "Company ethos, values, and principles", owner: "full", admin: "none", user: "none" },
    ],
  },
];

function AccessBadge({ level }: { level: AccessLevel }) {
  switch (level) {
    case "full":
      return (
        <div className="flex items-center gap-1.5">
          <Check className="h-4 w-4 text-green-600" />
          <span className="text-xs font-medium text-green-700 dark:text-green-400">Full Access</span>
        </div>
      );
    case "view":
      return (
        <div className="flex items-center gap-1.5">
          <Minus className="h-4 w-4 text-amber-500" />
          <span className="text-xs font-medium text-amber-600 dark:text-amber-400">View Only</span>
        </div>
      );
    case "none":
      return (
        <div className="flex items-center gap-1.5">
          <X className="h-4 w-4 text-red-400" />
          <span className="text-xs font-medium text-muted-foreground">No Access</span>
        </div>
      );
  }
}

const ROLE_INFO = [
  {
    role: "Owner",
    icon: Crown,
    color: "text-amber-500",
    bgColor: "bg-amber-50 dark:bg-amber-900/20",
    borderColor: "border-amber-500",
    description: "Full system access with exclusive controls over sensitive areas like Product Roadmap and Ethos. Can manage all roles and invite admins.",
    capabilities: [
      "All Admin capabilities",
      "Access owner-only pages (Product Roadmap, Ethos)",
      "Invite users with Admin role",
      "Manage SSO configuration",
      "Cannot be demoted by other roles",
    ],
  },
  {
    role: "Admin",
    icon: ShieldCheck,
    color: "text-blue-500",
    bgColor: "bg-blue-50 dark:bg-blue-900/20",
    borderColor: "border-blue-500",
    description: "Full access to all administrative functions except owner-restricted areas. Can manage users, configurations, and all operational tools.",
    capabilities: [
      "Access admin dashboard and all admin pages",
      "Manage users, groups, and invites",
      "Configure services, taxes, and coverage",
      "Manage campaigns, CMS, and developer tools",
      "Cannot access owner-only pages",
    ],
  },
  {
    role: "User",
    icon: UserIcon,
    color: "text-gray-500",
    bgColor: "bg-gray-50 dark:bg-gray-900/20",
    borderColor: "border-gray-400",
    description: "Standard authenticated user with access to plan management, product catalog, and help center. No access to administrative functions.",
    capabilities: [
      "Create and manage plans",
      "Browse product catalog",
      "View activity dashboard",
      "Access help center and AI assistant",
      "No admin section access",
    ],
  },
  {
    role: "Tester",
    icon: UserIcon,
    color: "text-violet-500",
    bgColor: "bg-violet-50 dark:bg-violet-900/20",
    borderColor: "border-violet-400",
    description: "Distinct beta-ready account role with exactly the same subscriber access and restrictions as User.",
    capabilities: [
      "Same subscriber portal and navigation as User",
      "Same plan, usage, billing, support, and help access as User",
      "No staff, partner, owner, or CURP access",
    ],
  },
  {
    role: "Agent",
    icon: UserCog,
    color: "text-teal-500",
    bgColor: "bg-teal-50 dark:bg-teal-900/20",
    borderColor: "border-teal-500",
    description: "Operational role for customer-facing agents who need CRM visibility and assigned support tools without full admin access.",
    capabilities: [
      "Access agent dashboard and CRM views",
      "Work assigned customer records",
      "Handle support conversations and follow-ups",
      "No admin configuration access",
    ],
  },
  {
    role: "Partner",
    icon: Briefcase,
    color: "text-emerald-500",
    bgColor: "bg-emerald-50 dark:bg-emerald-900/20",
    borderColor: "border-emerald-500",
    descriptionKey: "roles.partner.description",
    capabilityKeys: [
      "roles.partner.cap1",
      "roles.partner.cap2",
      "roles.partner.cap3",
      "roles.partner.cap4",
    ],
    description: "",
    capabilities: [],
  },
];

export default function AdminRoleManagement() {
  const [, setLocation] = useLocation();
  const [pendingRoleChange, setPendingRoleChange] = useState<{ id: string; role: string; label: string; organizationId?: string } | null>(null);
  const { t } = useLanguage();
  const { toast } = useToast();
  const { data: user, isLoading: userLoading } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });

  const { data: allUsers, isLoading: usersLoading } = useQuery<User[]>({
    queryKey: ["/api/admin/role-management/users"],
    retry: false,
  });

  // Org list for the Partner-role assignment dropdown. Server-side
  // /api/wnoc/organizations returns the full catalog for admin/owner.
  const { data: organizations = [] } = useQuery<OrgOption[]>({
    queryKey: ["/api/wnoc/organizations"],
  });

  // Use the real DB role (not the effective one) so that an owner currently
  // previewing as user/agent doesn't lose access to their own controls here.
  // The Role Management page itself is the only safety hatch out of an
  // override applied via this page.
  const realRole = user?.realRole ?? user?.role;
  const isOwner = realRole === "owner";
  const isAdminOrOwner = realRole === "admin" || realRole === "owner";
  const currentViewAs = user?.viewAsRole ?? null;

  // Promotion state for the Partner-role two-step flow. Switching to
  // "partner" requires picking an organization, so the dropdown opens a
  // dialog instead of issuing the PATCH immediately.
  const [partnerPromotion, setPartnerPromotion] = useState<{ id: string; label: string; orgId: string; role: "partner" | "agent" } | null>(
    null,
  );

  const changeRoleMutation = useMutation({
    // Both decision-rationale (always required) and organizationId
    // (required when promoting to partner) flow into the same PATCH.
    mutationFn: ({
      id,
      role,
      decision,
      organizationId,
    }: {
      id: string;
      role: string;
      decision: DecisionRationale;
      organizationId?: string;
    }) =>
      apiRequest(
        "PATCH",
        `/api/admin/role-management/users/${id}/role`,
        role === "partner" || role === "agent"
          ? { role, decision, organizationId }
          : { role, decision },
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/role-management/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      toast({ title: "Role updated" });
      setPartnerPromotion(null);
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to update role",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const setViewAsMutation = useMutation({
    mutationFn: (role: "agent" | "user" | "tester" | "partner") =>
      apiRequest("POST", "/api/auth/role-view", { role }),
    onSuccess: async (_data, role) => {
      // Invalidate everything — every gated query needs to refetch under the
      // new effective role. The auth user query is updated first so the rest
      // of the UI reads the new role immediately.
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] }, { throwOnError: true });
      await queryClient.invalidateQueries();
      toast({ title: `Now previewing as ${role}` });
      if (role === "agent") setLocation("/me");
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to start role view",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const exitViewAsMutation = useMutation({
    mutationFn: () => apiRequest("DELETE", "/api/auth/role-view"),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] }, { throwOnError: true });
      await queryClient.invalidateQueries();
      toast({ title: "Exited role view" });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to exit role view",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  if (userLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const roleCounts = {
    owner: allUsers?.filter(u => u.role === "owner").length || 0,
    admin: allUsers?.filter(u => u.role === "admin").length || 0,
    user: allUsers?.filter(u => u.role === "user").length || 0,
    tester: allUsers?.filter(u => u.role === "tester").length || 0,
    agent: allUsers?.filter(u => u.role === "agent").length || 0,
    partner: allUsers?.filter(u => u.role === "partner").length || 0,
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-background to-muted/30">
      <header className="sticky top-0 z-40 w-full border-b bg-background/80 dark:bg-background/80 backdrop-blur-md">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/favicon.png" alt="Dot" className="h-6 w-6 dark:hidden" />
            <div>
              <h1 className="text-lg font-bold tracking-tight">{t("roles.title")}</h1>
              <p className="text-xs text-muted-foreground hidden sm:block">{t("roles.subtitle")}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <LanguageSelector />
            <ThemeToggle />
            <Link href="/admin">
              <Button variant="outline" size="sm" className="gap-2">
                <ArrowLeft className="h-4 w-4" />
                <span className="hidden sm:inline">{t("nav.backToAdmin")}</span>
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <div className="container mx-auto px-4 py-8">
        <RoeAgentChat />
        {isOwner && <BrandAdminAssignments />}
        {isAdminOrOwner && (
          <Card
            className="mb-6 border-l-4 border-amber-500 bg-amber-50/40 dark:bg-amber-900/10"
            data-testid="card-view-as"
          >
            <CardHeader className="pb-3">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-lg bg-amber-100 dark:bg-amber-900/30">
                  <Eye className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                </div>
                <div>
                  <CardTitle className="text-base">View as another role</CardTitle>
                  <CardDescription>
                    Preview the platform exactly as an Agent, Partner, User, or Tester would
                    see it. Your real role and account are unchanged. Sign out or
                    click "Exit role view" to restore your real role.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {currentViewAs ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-sm">
                    You are currently previewing as{" "}
                    <span className="font-semibold capitalize">{currentViewAs}</span>.
                    Admin features are hidden until you exit.
                  </div>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => exitViewAsMutation.mutate()}
                    disabled={exitViewAsMutation.isPending}
                    data-testid="button-role-view-exit"
                    className="gap-2"
                  >
                    {exitViewAsMutation.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <LogOut className="h-4 w-4" />
                    )}
                    Exit role view
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setViewAsMutation.mutate("agent")}
                    disabled={setViewAsMutation.isPending}
                    data-testid="button-role-view-agent"
                    className="gap-2"
                  >
                    <UserCog className="h-4 w-4 text-teal-500" />
                    View as Agent
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setViewAsMutation.mutate("partner")}
                    disabled={setViewAsMutation.isPending}
                    data-testid="button-role-view-partner"
                    className="gap-2"
                  >
                    <Briefcase className="h-4 w-4 text-indigo-500" />
                    View as Partner
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setViewAsMutation.mutate("user")}
                    disabled={setViewAsMutation.isPending}
                    data-testid="button-role-view-user"
                    className="gap-2"
                  >
                    <UserIcon className="h-4 w-4 text-gray-500" />
                    View as User
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setViewAsMutation.mutate("tester")}
                    disabled={setViewAsMutation.isPending}
                    data-testid="button-role-view-tester"
                    className="gap-2"
                  >
                    <UserIcon className="h-4 w-4 text-violet-500" />
                    View as Tester
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
          {ROLE_INFO.map((info) => {
            const Icon = info.icon;
            const count =
              info.role === "Owner"
                ? roleCounts.owner
                : info.role === "Admin"
                  ? roleCounts.admin
                  : info.role === "Agent"
                    ? roleCounts.agent
                    : info.role === "Partner"
                      ? roleCounts.partner
                      : info.role === "Tester"
                        ? roleCounts.tester
                        : roleCounts.user;
            return (
              <Card key={info.role} className={`border-l-4 ${info.borderColor}`}>
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className={`p-2.5 rounded-lg ${info.bgColor}`}>
                        <Icon className={`h-5 w-5 ${info.color}`} />
                      </div>
                      <div>
                        <CardTitle className="text-lg">{info.role}</CardTitle>
                        <div className="flex items-center gap-2 mt-0.5">
                          <Badge variant="secondary" className="text-xs">
                            {usersLoading ? "..." : count} {count === 1 ? "user" : "users"}
                          </Badge>
                        </div>
                      </div>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground mb-3">
                    {info.descriptionKey ? t(info.descriptionKey) : info.description}
                  </p>
                  <div className="space-y-1.5">
                    {(info.capabilityKeys
                      ? info.capabilityKeys.map((k) => t(k))
                      : info.capabilities
                    ).map((cap, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-xs">
                        <Check className="h-3.5 w-3.5 text-green-500 mt-0.5 shrink-0" />
                        <span>{cap}</span>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>

        <Tabs defaultValue="matrix" className="space-y-6">
          <TabsList className="grid w-full max-w-md grid-cols-2">
            <TabsTrigger value="matrix" className="gap-2">
              <Shield className="h-4 w-4" />
              Permission Matrix
            </TabsTrigger>
            <TabsTrigger value="users" className="gap-2">
              <UserCog className="h-4 w-4" />
              Users by Role
            </TabsTrigger>
          </TabsList>

          <TabsContent value="matrix" className="space-y-6">
            {PERMISSION_CATEGORIES.map((cat) => (
              <Card key={cat.category}>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{cat.category}</CardTitle>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="min-w-[200px]">Feature</TableHead>
                        <TableHead className="text-center w-[140px]">
                          <div className="flex items-center justify-center gap-1.5">
                            <Crown className="h-3.5 w-3.5 text-amber-500" />
                            Owner
                          </div>
                        </TableHead>
                        <TableHead className="text-center w-[140px]">
                          <div className="flex items-center justify-center gap-1.5">
                            <ShieldCheck className="h-3.5 w-3.5 text-blue-500" />
                            Admin
                          </div>
                        </TableHead>
                        <TableHead className="text-center w-[140px]">
                          <div className="flex items-center justify-center gap-1.5">
                            <UserIcon className="h-3.5 w-3.5 text-gray-500" />
                            User
                          </div>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cat.permissions.map((perm) => (
                        <TableRow key={perm.feature}>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-sm">{perm.feature}</span>
                              <Tooltip>
                                <TooltipTrigger>
                                  <Info className="h-3.5 w-3.5 text-muted-foreground" />
                                </TooltipTrigger>
                                <TooltipContent side="right" className="max-w-[250px]">
                                  <p className="text-xs">{perm.description}</p>
                                </TooltipContent>
                              </Tooltip>
                            </div>
                          </TableCell>
                          <TableCell className="text-center">
                            <div className="flex justify-center">
                              <AccessBadge level={perm.owner} />
                            </div>
                          </TableCell>
                          <TableCell className="text-center">
                            <div className="flex justify-center">
                              <AccessBadge level={perm.admin} />
                            </div>
                          </TableCell>
                          <TableCell className="text-center">
                            <div className="flex justify-center">
                              <AccessBadge level={perm.user} />
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            ))}
          </TabsContent>

          <TabsContent value="users" className="space-y-6">
            {usersLoading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              </div>
            ) : (
              <>
                {(["owner", "admin", "agent", "partner", "user", "tester"] as const).map((roleKey) => {
                  const roleUsers = allUsers?.filter(u => u.role === roleKey) || [];
                  const info = ROLE_INFO.find(r => r.role.toLowerCase() === roleKey)!;
                  const Icon = info.icon;
                  return (
                    <Card key={roleKey} className={`border-l-4 ${info.borderColor}`}>
                      <CardHeader className="pb-3">
                        <div className="flex items-center gap-3">
                          <Icon className={`h-5 w-5 ${info.color}`} />
                          <CardTitle className="text-base">{info.role}s</CardTitle>
                          <Badge variant="secondary">{roleUsers.length}</Badge>
                        </div>
                        <CardDescription>
                          {info.descriptionKey ? t(info.descriptionKey) : info.description}
                        </CardDescription>
                      </CardHeader>
                      <CardContent>
                        {roleUsers.length === 0 ? (
                          <p className="text-sm text-muted-foreground py-4 text-center">No users with this role</p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                            {roleUsers.map((u) => {
                              const canEditThisUser = isOwner || u.role !== "owner";
                              const isPending =
                                changeRoleMutation.isPending &&
                                changeRoleMutation.variables?.id === u.id;
                              return (
                                <div
                                  key={u.id}
                                  className="flex items-center gap-3 p-3 rounded-lg bg-muted/50 border"
                                  data-testid={`row-role-user-${u.id}`}
                                >
                                  <div className={`h-9 w-9 rounded-full ${info.bgColor} flex items-center justify-center shrink-0`}>
                                    <span className="text-sm font-bold">{u.name?.[0]?.toUpperCase() || u.email[0].toUpperCase()}</span>
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="text-sm font-medium truncate">{u.name || "Unnamed"}</p>
                                    <p className="text-xs text-muted-foreground truncate">{u.email}</p>
                                  </div>
                                  {canEditThisUser && (
                                    <Select
                                      value={u.role}
                                      disabled={isPending}
                                      onValueChange={(role) => {
                                         if (role === "partner" || role === "agent") {
                                           // Tenant-scoped roles require an
                                           // organizationId — collect it, then
                                          // hand off to the existing
                                          // decision-rationale dialog.
                                          setPartnerPromotion({
                                            id: u.id,
                                            label: u.name || u.email,
                                            orgId: organizations[0]?.id || "",
                                             role,
                                          });
                                        } else {
                                          setPendingRoleChange({ id: u.id, role, label: u.name || u.email });
                                        }
                                      }}
                                    >
                                      <SelectTrigger
                                        className="w-[120px] h-8 text-xs"
                                        data-testid={`select-role-${u.id}`}
                                      >
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="user">User</SelectItem>
                                        <SelectItem value="tester">Tester</SelectItem>
                                        <SelectItem value="agent">Agent</SelectItem>
                                        <SelectItem value="partner">Partner</SelectItem>
                                        {isOwner && <SelectItem value="admin">Admin</SelectItem>}
                                        {isOwner && <SelectItem value="owner">Owner</SelectItem>}
                                      </SelectContent>
                                    </Select>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/*
        Org-picker dialog (Task #193). Step 1 of the partner-promotion
        flow: collect the wholesale organization the user will be
        scoped to. On confirm we hand off to the existing decision-
        rationale dialog so a reason still gets recorded.
      */}
      <PartnerOrgPickerDialog
        open={!!partnerPromotion}
        organizations={organizations}
        value={partnerPromotion?.orgId || ""}
        isPending={false}
        role={partnerPromotion?.role || "partner"}
        onChange={(orgId) =>
          setPartnerPromotion((prev) => (prev ? { ...prev, orgId } : prev))
        }
        onCancel={() => setPartnerPromotion(null)}
        onConfirm={() => {
          if (!partnerPromotion || !partnerPromotion.orgId) return;
          // Hand off to the decision-rationale dialog. We thread the
          // chosen org through pendingRoleChange so the final mutation
          // sends both decision and organizationId.
          setPendingRoleChange({
            id: partnerPromotion.id,
            role: partnerPromotion.role,
            label: partnerPromotion.label,
            organizationId: partnerPromotion.orgId,
          });
          setPartnerPromotion(null);
        }}
      />

      <DecisionRationaleDialog
        open={!!pendingRoleChange}
        onOpenChange={(o) => !o && setPendingRoleChange(null)}
        title="Change user role"
        description={pendingRoleChange ? `Change ${pendingRoleChange.label} to "${pendingRoleChange.role}". Add a one-sentence reason for the decision log.` : ""}
        actionLabel="Change role"
        isPending={changeRoleMutation.isPending}
        onConfirm={(decision) => {
          if (!pendingRoleChange) return;
          changeRoleMutation.mutate(
            {
              id: pendingRoleChange.id,
              role: pendingRoleChange.role,
              decision,
              organizationId: pendingRoleChange.organizationId,
            },
            { onSuccess: () => setPendingRoleChange(null) },
          );
        }}
      />
    </div>
  );
}

interface PartnerOrgPickerDialogProps {
  open: boolean;
  organizations: OrgOption[];
  value: string;
  isPending: boolean;
  role: "partner" | "agent";
  onChange: (orgId: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

function PartnerOrgPickerDialog({
  open,
  organizations,
  value,
  isPending,
  role,
  onChange,
  onCancel,
  onConfirm,
}: PartnerOrgPickerDialogProps) {
  const { t } = useLanguage();
  if (!open) return null;
  // Lightweight modal — no shadcn Dialog import to keep this change small.
  // The existing change-role flow uses inline Select components and we
  // match that footprint.
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      data-testid="dialog-promote-partner"
    >
      <div className="w-full max-w-md rounded-lg border bg-background p-6 shadow-lg">
        <div className="flex items-center gap-3 mb-4">
          <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-900/20">
            <Briefcase className="h-5 w-5 text-emerald-500" />
          </div>
          <div>
            <h3 className="font-semibold text-base">
              {role === "agent" ? "Assign Agent organization" : t("roles.partnerPromote.title")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {role === "agent"
                ? "Choose the organization whose customers this Agent may activate."
                : t("roles.partnerPromote.description")}
            </p>
          </div>
        </div>
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger data-testid="select-promote-partner-org">
            <SelectValue placeholder={t("roles.partnerPromote.selectPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {organizations.map((org) => (
              <SelectItem key={org.id} value={org.id}>
                {org.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="outline" onClick={onCancel} disabled={isPending}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={onConfirm}
            disabled={!value || isPending}
            data-testid="button-confirm-promote-partner"
            className="gap-2"
          >
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("roles.partnerPromote.continue")}
          </Button>
        </div>
      </div>
    </div>
  );
}