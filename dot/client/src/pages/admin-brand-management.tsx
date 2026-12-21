import { useState, useMemo, useEffect } from "react";
import { Filter } from "bad-words";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AdminBackLink } from "@/components/AdminBackLink";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ArrowLeft,
  Plus,
  Trash2,
  Edit,
  Loader2,
  Save,
  X,
  Shuffle,
  Tag,
  Building,
  FileText,
  DollarSign,
  Truck,
  Copy,
  ExternalLink,
  Calendar,
  Palette,
  Smartphone,
  Upload,
  Image,
  Wifi,
  Signal,
  Battery,
  Type,
  Network,
  Server,
  Globe,
  Shield,
  Radio,
  CreditCard,
  Code,
  CheckCircle2,
  XCircle,
  FlaskConical,
  KeyRound,
} from "lucide-react";
import { BrandPaymentMethodsPanel } from "./admin-payment-methods";
import { BrandOnboardingAgentChat } from "@/components/scoped-agents";
import { BrandExclusionMcpConfig } from "@/components/admin/BrandExclusionMcpConfig";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Checkbox } from "@/components/ui/checkbox";
import type { ServiceProfile } from "@shared/schema";
import { DecisionRationaleDialog, type DecisionRationale } from "@/components/DecisionRationaleDialog";
import { useIsPartnerView } from "@/hooks/use-partner-view";
import { CaptivePortalSettings } from "@/components/captive-portal-settings";
import { PortalSettingsPanel } from "@/components/PortalSettingsPanel";
import { BrandImportDraft } from "@/components/BrandImportDraft";
import { useOwnerSelectedBrand } from "@/hooks/use-portal";

// Lightweight payload type carrying the optional service-profile association
// alongside brand/contract fields. The underscore prefix marks it as a
// client-side-only annotation that the mutationFn strips off before POST/PUT.
type BrandPayload = Partial<Brand> & { _serviceProfileIds?: string[] };
type ContractPayload = Partial<WholesaleContract> & { _serviceProfileIds?: string[] };

interface CurrentUser {
  id: string;
  role: string | null;
  brandWorkspace?: unknown;
}

interface Brand {
  id: string;
  brandUid: string | null;
  organizationId: string | null;
  name: string;
  description: string | null;
  status: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  fontFamily: string | null;
  networkDisplayName: string | null;
  esimAllowance: number | null;
  createdAt: string;
  updatedAt: string;
}

interface Organization {
  id: string;
  name: string;
  status: string | null;
}

interface CostConfig {
  platformCostPerMember?: number;
  softwareSupportCostPerSubscriber?: number;
  supportOtherCostPerSubscriber?: number;
  hostNetworkCostPerSub?: number;
  dataWholesaleCostPerGB?: number;
  paymentProcessingFeePct?: number;
  acquisitionCostPerSubscriber?: number;
  acquisitionCostPerMember?: number;
  basic30Cost?: number;
  full30Cost?: number;
  basic365Cost?: number;
  full365Cost?: number;
}

interface WholesaleContract {
  id: string;
  brandId: string | null;
  supplierId: string | null;
  name: string;
  contractType: string;
  status: string | null;
  effectiveDate: string | null;
  expirationDate: string | null;
  serviceTemplateId: number | null;
  costConfig: CostConfig;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ImsiProvider {
  id: string;
  name: string;
  providerCode: string;
  isActive: boolean;
}

interface ServiceTemplate {
  id: number;
  name: string;
  templateUid: string;
}

interface BusinessPlan {
  id: number;
  name: string;
}

export default function AdminBrandManagement() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("brands");
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<Brand | null>(null);
  const [editBrandBook, setEditBrandBook] = useState(false);
  const [filterOrg, setFilterOrg] = useState<string>("all");
  const [showAddContract, setShowAddContract] = useState(false);
  const [editingContract, setEditingContract] = useState<WholesaleContract | null>(null);
  const [filterBrand, setFilterBrand] = useState<string>("all");
  const [filterNetBrand, setFilterNetBrand] = useState<string>("all");
  const [filterConfigType, setFilterConfigType] = useState<string>("all");
  const [showAddNetConfig, setShowAddNetConfig] = useState(false);

  const { data: brands = [], isLoading, isError: brandsError, refetch: refetchBrands } = useQuery<Brand[]>({
    queryKey: ["/api/admin/brands"],
  });

  const { data: organizations = [] } = useQuery<Organization[]>({
    queryKey: ["/api/wnoc/organizations"],
  });

  const { data: contracts = [], isLoading: contractsLoading } = useQuery<WholesaleContract[]>({
    queryKey: ["/api/admin/wholesale-contracts"],
  });

  const { data: suppliers = [] } = useQuery<ImsiProvider[]>({
    queryKey: ["/api/admin/imsi-providers"],
  });

  const { data: serviceTemplates = [] } = useQuery<ServiceTemplate[]>({
    queryKey: ["/api/admin/service-templates"],
  });

  const { data: businessPlans = [] } = useQuery<BusinessPlan[]>({
    queryKey: ["/api/business-plans"],
  });

  interface NetworkConfig {
    id: number;
    brandId: string;
    configType: string;
    name: string;
    config: any;
    status: string | null;
    notes: string | null;
    createdAt: string;
    updatedAt: string;
  }

  const { data: networkConfigs = [], isLoading: netConfigsLoading } = useQuery<NetworkConfig[]>({
    queryKey: ["/api/admin/brand-network-configs"],
  });

  const filteredNetConfigs = networkConfigs.filter(c => {
    if (filterNetBrand !== "all" && c.brandId !== filterNetBrand) return false;
    if (filterConfigType !== "all" && c.configType !== filterConfigType) return false;
    return true;
  });

  const createNetConfigMutation = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/admin/brand-network-configs", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brand-network-configs"] });
      setShowAddNetConfig(false);
      toast({ title: "Created", description: "Network configuration added." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to create config", variant: "destructive" });
    },
  });

  const deleteNetConfigMutation = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/admin/brand-network-configs/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brand-network-configs"] });
      toast({ title: "Deleted", description: "Network configuration removed." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to delete config", variant: "destructive" });
    },
  });

  const CONFIG_TYPE_LABELS: Record<string, string> = {
    ip_range: "IP Range",
    port_config: "Port Configuration",
    ims_config: "IMS Configuration",
    peering_sbc: "Peering / SBC",
  };

  const CONFIG_TYPE_ICONS: Record<string, any> = {
    ip_range: Network,
    port_config: Server,
    ims_config: Globe,
    peering_sbc: Shield,
  };

  const filteredBrands = filterOrg === "all"
    ? brands
    : brands.filter(b => b.organizationId === filterOrg);

  const filteredContracts = filterBrand === "all"
    ? contracts
    : contracts.filter(c => c.brandId === filterBrand);

  const getOrgName = (orgId: string | null) => {
    if (!orgId) return "—";
    const org = organizations.find(o => o.id === orgId);
    return org ? org.name : orgId;
  };

  const getBrandName = (brandId: string | null) => {
    if (!brandId) return "—";
    const brand = brands.find(b => b.id === brandId);
    return brand ? brand.name : brandId;
  };

  const getSupplierName = (supplierId: string | null) => {
    if (!supplierId) return "—";
    const supplier = suppliers.find(s => s.id === supplierId);
    return supplier ? supplier.name : supplierId;
  };

  const getTemplateName = (templateId: number | null) => {
    if (!templateId) return "—";
    const template = serviceTemplates.find(t => t.id === templateId);
    return template ? template.name : `#${templateId}`;
  };

  const { data: currentUser } = useQuery<CurrentUser>({
    queryKey: ["/api/auth/user"],
  });
  const isOwner = currentUser?.role === "owner";
  const [selectedPortalBrand, selectPortalBrand] = useOwnerSelectedBrand(isOwner ? currentUser?.id : undefined);
  // Partners view their brand + contracts read-only; Dot staff own brand
  // configuration, contract setup, and all network configuration.
  const isPartner = useIsPartnerView();

  const createMutation = useMutation({
    mutationFn: async (data: BrandPayload) => {
      const { _serviceProfileIds, ...rest } = data;
      // The Brand POST route accepts `serviceProfileIds` inline; it silently
      // ignores the field for non-owners, so this single call is safe for
      // both Owner and Admin roles.
      const payload = Array.isArray(_serviceProfileIds)
        ? { ...rest, serviceProfileIds: _serviceProfileIds }
        : rest;
      const res = await apiRequest("POST", "/api/admin/brands", payload);
      return await res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brands"] });
      setShowAdd(false);
      toast({ title: "Created", description: "Brand created successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to create brand", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data, decision }: { id: string; data: BrandPayload; decision: DecisionRationale }) => {
      const { _serviceProfileIds, ...rest } = data;
      const base = Array.isArray(_serviceProfileIds)
        ? { ...rest, serviceProfileIds: _serviceProfileIds }
        : rest;
      const payload: Partial<Brand> & { serviceProfileIds?: string[]; decision: DecisionRationale } = {
        ...base,
        decision,
      };
      const res = await apiRequest("PUT", `/api/admin/brands/${id}`, payload);
      return await res.json();
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brands"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brands", vars.id, "service-profiles"] });
      setEditing(null);
      toast({ title: "Updated", description: "Brand updated successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to update brand", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: DecisionRationale }) =>
      apiRequest("DELETE", `/api/admin/brands/${id}`, { decision }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brands"] });
      setBrandToDelete(null);
      toast({ title: "Deleted", description: "Brand removed." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to delete brand", variant: "destructive" });
    },
  });

  const [brandToDelete, setBrandToDelete] = useState<{ id: string; name: string } | null>(null);
  const [pendingBrandUpdate, setPendingBrandUpdate] = useState<{ id: string; data: BrandPayload } | null>(null);
  const [contractToDelete, setContractToDelete] = useState<{ id: string; name: string } | null>(null);
  const [pendingContractUpdate, setPendingContractUpdate] = useState<{ id: string; data: ContractPayload } | null>(null);

  const seedMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/brands/seed"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brands"] });
      queryClient.invalidateQueries({ queryKey: ["/api/wnoc/organizations"] });
      toast({ title: "Seeded", description: "Default brands have been created." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to seed brands", variant: "destructive" });
    },
  });

  const toggleStatus = (brand: Brand) => {
    const newStatus = brand.status === "active" ? "inactive" : "active";
    setPendingBrandToggle({ brand, newStatus });
  };

  const createContractMutation = useMutation({
    mutationFn: async (data: ContractPayload) => {
      const { _serviceProfileIds, ...rest } = data;
      const payload = Array.isArray(_serviceProfileIds)
        ? { ...rest, serviceProfileIds: _serviceProfileIds }
        : rest;
      const res = await apiRequest("POST", "/api/admin/wholesale-contracts", payload);
      return await res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wholesale-contracts"] });
      // Brand-allowed-profiles set may have grown.
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brands"] });
      setShowAddContract(false);
      toast({ title: "Created", description: "Wholesale contract created successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to create contract", variant: "destructive" });
    },
  });

  const updateContractMutation = useMutation({
    mutationFn: async ({ id, data, decision }: { id: string; data: ContractPayload; decision: DecisionRationale }) => {
      const { _serviceProfileIds, ...rest } = data;
      const base = Array.isArray(_serviceProfileIds)
        ? { ...rest, serviceProfileIds: _serviceProfileIds }
        : rest;
      const payload: Partial<WholesaleContract> & { serviceProfileIds?: string[]; decision: DecisionRationale } = {
        ...base,
        decision,
      };
      const res = await apiRequest("PUT", `/api/admin/wholesale-contracts/${id}`, payload);
      return await res.json();
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wholesale-contracts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wholesale-contracts", vars.id, "service-profiles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brands"] });
      setEditingContract(null);
      toast({ title: "Updated", description: "Wholesale contract updated successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to update contract", variant: "destructive" });
    },
  });

  const deleteContractMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: DecisionRationale }) =>
      apiRequest("DELETE", `/api/admin/wholesale-contracts/${id}`, { decision }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wholesale-contracts"] });
      setContractToDelete(null);
      toast({ title: "Deleted", description: "Wholesale contract removed." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to delete contract", variant: "destructive" });
    },
  });

  const [pendingContractToggle, setPendingContractToggle] = useState<{ contract: WholesaleContract; newStatus: string } | null>(null);
  const [pendingBrandToggle, setPendingBrandToggle] = useState<{ brand: Brand; newStatus: string } | null>(null);

  const toggleContractStatus = (contract: WholesaleContract) => {
    const newStatus = contract.status === "active" ? "inactive" : "active";
    setPendingContractToggle({ contract, newStatus });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <AdminBackLink variant="ghost" />
        </div>

        <div className="flex items-center gap-3 mb-2">
          <Tag className="h-7 w-7 text-purple-600" />
          <h1 className="text-3xl font-bold text-foreground">Brand Management</h1>
        </div>
        <p className="text-muted-foreground mb-6 ml-10">
          Manage brands, their organization associations, and wholesale contract configurations.
        </p>

        {!isPartner && <BrandOnboardingAgentChat />}

        {isOwner && !isPartner && !currentUser?.brandWorkspace && (
          <PortalSettingsPanel brands={brands} selectedId={selectedPortalBrand} onSelect={selectPortalBrand}
            loading={isLoading} error={brandsError} onRetry={() => { void refetchBrands(); }}
            onEdit={id => { const brand = brands.find(item => item.id === id); if (brand) { setEditBrandBook(true); setEditing(brand); } }} />
        )}
        <div className="mb-3">
          <h2 className="text-sm font-semibold">Wholesale &amp; brand operations</h2>
          <p className="text-xs text-muted-foreground">Contracts, carrier configuration and restricted brand workspaces. These are not the subscriber portal.</p>
        </div>
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className={`flex w-full flex-wrap justify-start h-auto sm:grid sm:h-10 ${isPartner ? "sm:grid-cols-5 max-w-3xl" : "sm:grid-cols-6 max-w-4xl"}`}>
            <TabsTrigger value="brands" className="flex items-center gap-2">
              <Building className="h-4 w-4" />
              Brands
            </TabsTrigger>
            <TabsTrigger value="wholesale-contracts" className="flex items-center gap-2">
              <FileText className="h-4 w-4" />
              Wholesale Contracts
            </TabsTrigger>
            <TabsTrigger value="captive-portal" className="flex items-center gap-2">
              <Globe className="h-4 w-4" />
              Captive Portal
            </TabsTrigger>
            {!isPartner && (
              <TabsTrigger value="network-config" className="flex items-center gap-2">
                <Network className="h-4 w-4" />
                Network Config
              </TabsTrigger>
            )}
            <TabsTrigger value="payment-methods" className="flex items-center gap-2" data-testid="tab-payment-methods">
              <CreditCard className="h-4 w-4" />
              Payment Methods
            </TabsTrigger>
            <TabsTrigger value="developer-onboarding" className="flex items-center gap-2" data-testid="tab-developer-onboarding">
              <Code className="h-4 w-4" />
              Developer Onboarding
            </TabsTrigger>
          </TabsList>

          <TabsContent value="brands">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Building className="h-5 w-5 text-purple-500" />
                      Brands
                    </CardTitle>
                    <CardDescription className="mt-1">
                      Configure brands linked to organizations for product and plan management.
                    </CardDescription>
                  </div>
                  {!isPartner && (
                    <div className="flex gap-2">
                      {brands.length === 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => seedMutation.mutate()}
                          disabled={seedMutation.isPending}
                        >
                          {seedMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Shuffle className="h-4 w-4 mr-1" />}
                          Seed Defaults
                        </Button>
                      )}
                      <Button size="sm" onClick={() => setShowAdd(true)}>
                        <Plus className="h-4 w-4 mr-1" />
                        Add Brand
                      </Button>
                    </div>
                  )}
                </div>
                {organizations.length > 0 && (
                  <div className="mt-3">
                    <Select value={filterOrg} onValueChange={setFilterOrg}>
                      <SelectTrigger className="w-[250px]">
                        <SelectValue placeholder="Filter by organization" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Organizations</SelectItem>
                        {organizations.map(org => (
                          <SelectItem key={org.id} value={org.id}>{org.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </CardHeader>
              <CardContent>
                {isLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-6 w-6 animate-spin text-purple-500" />
                  </div>
                ) : filteredBrands.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Tag className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                    <p className="font-medium">No brands configured</p>
                    <p className="text-sm mt-1">
                      {isPartner
                        ? "No brands have been configured yet."
                        : 'Click "Seed Defaults" to load standard brands or "Add Brand" to create custom ones.'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredBrands.map((brand) => {
                      const brandContracts = contracts.filter(c => c.brandId === brand.id);
                      return (
                        <div
                          key={brand.id}
                          className={`flex items-center justify-between p-4 rounded-lg border ${
                            brand.status === "active" ? "bg-background border-border" : "bg-muted border-border opacity-60"
                          }`}
                        >
                          <div className="flex items-center gap-3 flex-1">
                            {brand.logoUrl ? (
                              <img src={brand.logoUrl} alt={brand.name} className="w-10 h-10 rounded-lg object-contain border" />
                            ) : (
                              <div className="w-10 h-10 rounded-lg border bg-muted flex items-center justify-center">
                                <Tag className="h-5 w-5 text-muted-foreground/40" />
                              </div>
                            )}
                            <div className="flex-1">
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-foreground">{brand.name}</span>
                                <Badge variant={brand.status === "active" ? "default" : "secondary"} className="text-xs">
                                  {brand.status || "active"}
                                </Badge>
                                {brandContracts.length > 0 && (
                                  <Badge variant="outline" className="text-xs">
                                    <FileText className="h-3 w-3 mr-1" />
                                    {brandContracts.length} contract{brandContracts.length !== 1 ? "s" : ""}
                                  </Badge>
                                )}
                              </div>
                              {brand.description && (
                                <p className="text-sm text-muted-foreground mt-1">{brand.description}</p>
                              )}
                              <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                                <span className="flex items-center gap-1">
                                  <Building className="h-3 w-3" />
                                  {getOrgName(brand.organizationId)}
                                </span>
                                {brand.networkDisplayName && (
                                  <span className="flex items-center gap-1">
                                    <Smartphone className="h-3 w-3" />
                                    {brand.networkDisplayName}
                                  </span>
                                )}
                                {(brand.primaryColor || brand.secondaryColor) && (
                                  <span className="flex items-center gap-1">
                                    <span className="w-3 h-3 rounded-full border" style={{ backgroundColor: brand.primaryColor || '#ccc' }} />
                                    <span className="w-3 h-3 rounded-full border" style={{ backgroundColor: brand.secondaryColor || '#ccc' }} />
                                  </span>
                                )}
                                {brand.esimAllowance != null && brand.esimAllowance > 0 && (
                                  <span className="flex items-center gap-1">
                                    <Wifi className="h-3 w-3" />
                                    {brand.esimAllowance} eSIMs
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                          {!isPartner && (
                            <div className="flex items-center gap-2 ml-4">
                              <Switch
                                checked={brand.status === "active"}
                                onCheckedChange={() => toggleStatus(brand)}
                              />
                              <Button variant="ghost" size="icon" onClick={() => setEditing(brand)}>
                                <Edit className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-red-500 hover:text-red-700"
                                onClick={() => setBrandToDelete({ id: brand.id, name: brand.name })}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="captive-portal">
            <CaptivePortalSettings brands={brands} readOnly={isPartner} />
          </TabsContent>

          <TabsContent value="wholesale-contracts">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <FileText className="h-5 w-5 text-green-600" />
                      Wholesale Contracts
                    </CardTitle>
                    <CardDescription className="mt-1">
                      Configure wholesale contracts with supplier cost basis, service templates, and pricing structures.
                      Cost configurations can be imported from Business Planning.
                    </CardDescription>
                  </div>
                  {!isPartner && (
                    <Button size="sm" onClick={() => setShowAddContract(true)} disabled={brands.length === 0}>
                      <Plus className="h-4 w-4 mr-1" />
                      Add Contract
                    </Button>
                  )}
                </div>
                {brands.length > 0 && (
                  <div className="mt-3">
                    <Select value={filterBrand} onValueChange={setFilterBrand}>
                      <SelectTrigger className="w-[250px]">
                        <SelectValue placeholder="Filter by brand" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Brands</SelectItem>
                        {brands.map(b => (
                          <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </CardHeader>
              <CardContent>
                {contractsLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-6 w-6 animate-spin text-green-500" />
                  </div>
                ) : filteredContracts.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <FileText className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                    <p className="font-medium">No wholesale contracts configured</p>
                    <p className="text-sm mt-1">
                      {brands.length === 0
                        ? "Create a brand first, then add wholesale contracts."
                        : 'Click "Add Contract" to create a new wholesale contract.'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredContracts.map((contract) => (
                      <div
                        key={contract.id}
                        className={`p-4 rounded-lg border ${
                          contract.status === "active" ? "bg-background border-border" : "bg-muted border-border opacity-60"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-foreground">{contract.name}</span>
                              <Badge variant={contract.contractType === "standard" ? "default" : "outline"} className="text-xs">
                                {contract.contractType}
                              </Badge>
                              <Badge variant={contract.status === "active" ? "default" : "secondary"} className="text-xs">
                                {contract.status || "active"}
                              </Badge>
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-muted-foreground">
                              <span className="flex items-center gap-1">
                                <Tag className="h-3 w-3" />
                                {getBrandName(contract.brandId)}
                              </span>
                              <span className="flex items-center gap-1">
                                <Truck className="h-3 w-3" />
                                {getSupplierName(contract.supplierId)}
                              </span>
                              {contract.serviceTemplateId && (
                                <span className="flex items-center gap-1">
                                  <FileText className="h-3 w-3" />
                                  Template: {getTemplateName(contract.serviceTemplateId)}
                                </span>
                              )}
                              {contract.effectiveDate && (
                                <span className="flex items-center gap-1">
                                  <Calendar className="h-3 w-3" />
                                  {contract.effectiveDate}{contract.expirationDate ? ` — ${contract.expirationDate}` : ""}
                                </span>
                              )}
                            </div>
                            {contract.costConfig && Object.keys(contract.costConfig).length > 0 && (
                              <div className="flex flex-wrap gap-2 mt-2">
                                {contract.costConfig.hostNetworkCostPerSub != null && contract.costConfig.hostNetworkCostPerSub > 0 && (
                                  <Badge variant="outline" className="text-xs font-mono">
                                    <DollarSign className="h-3 w-3 mr-0.5" />
                                    Network: ${contract.costConfig.hostNetworkCostPerSub}/sub
                                  </Badge>
                                )}
                                {contract.costConfig.dataWholesaleCostPerGB != null && contract.costConfig.dataWholesaleCostPerGB > 0 && (
                                  <Badge variant="outline" className="text-xs font-mono">
                                    <DollarSign className="h-3 w-3 mr-0.5" />
                                    Data: ${contract.costConfig.dataWholesaleCostPerGB}/GB
                                  </Badge>
                                )}
                                {contract.costConfig.platformCostPerMember != null && contract.costConfig.platformCostPerMember > 0 && (
                                  <Badge variant="outline" className="text-xs font-mono">
                                    <DollarSign className="h-3 w-3 mr-0.5" />
                                    Platform: ${contract.costConfig.platformCostPerMember}/member
                                  </Badge>
                                )}
                              </div>
                            )}
                            {contract.notes && (
                              <p className="text-sm text-muted-foreground mt-1">{contract.notes}</p>
                            )}
                          </div>
                          {!isPartner && (
                            <div className="flex items-center gap-2 ml-4">
                              <Switch
                                checked={contract.status === "active"}
                                onCheckedChange={() => toggleContractStatus(contract)}
                              />
                              <Button variant="ghost" size="icon" onClick={() => setEditingContract(contract)}>
                                <Edit className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-red-500 hover:text-red-700"
                                onClick={() => setContractToDelete({ id: contract.id, name: contract.name })}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {!isPartner && (
          <TabsContent value="network-config">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Network className="h-5 w-5 text-cyan-500" />
                      Network Configuration
                    </CardTitle>
                    <CardDescription className="mt-1">
                      Configure IP ranges, port settings, IMS configurations, and peering (SBC) settings per brand.
                    </CardDescription>
                  </div>
                  <Button onClick={() => setShowAddNetConfig(true)}>
                    <Plus className="h-4 w-4 mr-1" />
                    Add Configuration
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-3 mb-4">
                  <Select value={filterNetBrand} onValueChange={setFilterNetBrand}>
                    <SelectTrigger className="w-[180px]">
                      <SelectValue placeholder="Filter by brand" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Brands</SelectItem>
                      {brands.map(b => (
                        <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={filterConfigType} onValueChange={setFilterConfigType}>
                    <SelectTrigger className="w-[180px]">
                      <SelectValue placeholder="Filter by type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Types</SelectItem>
                      <SelectItem value="ip_range">IP Ranges</SelectItem>
                      <SelectItem value="port_config">Port Configuration</SelectItem>
                      <SelectItem value="ims_config">IMS Configuration</SelectItem>
                      <SelectItem value="peering_sbc">Peering / SBC</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {netConfigsLoading ? (
                  <div className="flex justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                  </div>
                ) : filteredNetConfigs.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">
                    <Network className="h-12 w-12 mx-auto mb-3 opacity-30" />
                    <p>No network configurations found. Add one to get started.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredNetConfigs.map(config => {
                      const TypeIcon = CONFIG_TYPE_ICONS[config.configType] || Network;
                      return (
                        <div key={config.id} className="border rounded-lg p-4">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3 flex-1">
                              <TypeIcon className="h-5 w-5 mt-0.5 text-muted-foreground" />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-medium">{config.name}</span>
                                  <Badge variant="outline">{CONFIG_TYPE_LABELS[config.configType] || config.configType}</Badge>
                                  <Badge variant={config.status === "active" ? "default" : "secondary"}>
                                    {config.status || "active"}
                                  </Badge>
                                </div>
                                <p className="text-xs text-muted-foreground mt-1">Brand: {getBrandName(config.brandId)}</p>
                                {config.notes && <p className="text-xs text-muted-foreground mt-0.5">{config.notes}</p>}
                                <div className="mt-2 bg-muted rounded p-2">
                                  <pre className="text-xs font-mono whitespace-pre-wrap overflow-auto max-h-[120px]">
                                    {JSON.stringify(config.config, null, 2)}
                                  </pre>
                                </div>
                              </div>
                            </div>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="text-destructive hover:text-destructive"
                              onClick={() => {
                                if (confirm("Delete this network configuration?")) {
                                  deleteNetConfigMutation.mutate(config.id);
                                }
                              }}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
          )}

          <TabsContent value="payment-methods">
            <BrandPaymentMethodsPanel embedded />
          </TabsContent>

          <TabsContent value="developer-onboarding">
            <DeveloperOnboardingTab onNavigateTab={setActiveTab} isPartner={isPartner} />
          </TabsContent>
        </Tabs>

        <NetworkConfigFormDialog
          open={showAddNetConfig}
          onOpenChange={setShowAddNetConfig}
          brands={brands}
          onSubmit={(data) => createNetConfigMutation.mutate(data)}
          isPending={createNetConfigMutation.isPending}
        />

        <BrandFormDialog
          open={showAdd}
          onOpenChange={setShowAdd}
          title="Add Brand"
          description="Create a new brand linked to an organization."
          organizations={organizations}
          onSubmit={(data) => createMutation.mutate(data)}
          isPending={createMutation.isPending}
          isOwner={isOwner}
        />

        <BrandFormDialog
          open={!!editing}
          onOpenChange={() => { setEditing(null); setEditBrandBook(false); }}
          title="Edit Brand"
          description="Update the brand configuration."
          organizations={organizations}
          initialData={editing || undefined}
          initialTab={editBrandBook ? "branding" : "general"}
          onSubmit={(data) => editing && setPendingBrandUpdate({ id: editing.id, data })}
          isPending={updateMutation.isPending}
          isOwner={isOwner}
        />

        <ContractFormDialog
          open={showAddContract}
          onOpenChange={setShowAddContract}
          title="Add Wholesale Contract"
          description="Create a new wholesale contract with supplier cost basis and service template."
          brands={brands}
          suppliers={suppliers}
          serviceTemplates={serviceTemplates}
          businessPlans={businessPlans}
          onSubmit={(data) => createContractMutation.mutate(data)}
          isPending={createContractMutation.isPending}
          isOwner={isOwner}
        />

        <ContractFormDialog
          open={!!editingContract}
          onOpenChange={() => setEditingContract(null)}
          title="Edit Wholesale Contract"
          description="Update the contract configuration and cost structure."
          brands={brands}
          suppliers={suppliers}
          serviceTemplates={serviceTemplates}
          businessPlans={businessPlans}
          initialData={editingContract || undefined}
          onSubmit={(data) => editingContract && setPendingContractUpdate({ id: editingContract.id, data })}
          isPending={updateContractMutation.isPending}
          isOwner={isOwner}
        />

        <DecisionRationaleDialog
          open={!!brandToDelete}
          onOpenChange={(o) => !o && setBrandToDelete(null)}
          title="Delete brand"
          description={brandToDelete ? `Permanently delete "${brandToDelete.name}". Add a one-sentence reason for the decision log.` : ""}
          actionLabel="Delete brand"
          destructive
          isPending={deleteMutation.isPending}
          onConfirm={(decision) => brandToDelete && deleteMutation.mutate({ id: brandToDelete.id, decision })}
        />

        <DecisionRationaleDialog
          open={!!pendingBrandUpdate}
          onOpenChange={(o) => !o && setPendingBrandUpdate(null)}
          title="Update brand"
          description="Add a one-sentence reason for the decision log before saving brand changes."
          actionLabel="Save brand"
          isPending={updateMutation.isPending}
          onConfirm={(decision) => {
            if (!pendingBrandUpdate) return;
            updateMutation.mutate(
              { ...pendingBrandUpdate, decision },
              { onSuccess: () => setPendingBrandUpdate(null) },
            );
          }}
        />

        <DecisionRationaleDialog
          open={!!pendingBrandToggle}
          onOpenChange={(o) => !o && setPendingBrandToggle(null)}
          title={pendingBrandToggle?.newStatus === "active" ? "Activate brand" : "Deactivate brand"}
          description={pendingBrandToggle ? `Switch "${pendingBrandToggle.brand.name}" to ${pendingBrandToggle.newStatus}. Add a one-sentence reason for the decision log.` : ""}
          actionLabel={pendingBrandToggle?.newStatus === "active" ? "Activate" : "Deactivate"}
          isPending={updateMutation.isPending}
          onConfirm={(decision) => {
            if (!pendingBrandToggle) return;
            updateMutation.mutate(
              { id: pendingBrandToggle.brand.id, data: { status: pendingBrandToggle.newStatus }, decision },
              { onSuccess: () => setPendingBrandToggle(null) },
            );
          }}
        />

        <DecisionRationaleDialog
          open={!!contractToDelete}
          onOpenChange={(o) => !o && setContractToDelete(null)}
          title="Delete wholesale contract"
          description={contractToDelete ? `Permanently delete "${contractToDelete.name}". Add a one-sentence reason for the decision log.` : ""}
          actionLabel="Delete contract"
          destructive
          isPending={deleteContractMutation.isPending}
          onConfirm={(decision) => contractToDelete && deleteContractMutation.mutate({ id: contractToDelete.id, decision })}
        />

        <DecisionRationaleDialog
          open={!!pendingContractUpdate}
          onOpenChange={(o) => !o && setPendingContractUpdate(null)}
          title="Update wholesale contract"
          description="Add a one-sentence reason for the decision log before saving contract changes."
          actionLabel="Save contract"
          isPending={updateContractMutation.isPending}
          onConfirm={(decision) => {
            if (!pendingContractUpdate) return;
            updateContractMutation.mutate(
              { ...pendingContractUpdate, decision },
              { onSuccess: () => setPendingContractUpdate(null) },
            );
          }}
        />

        <DecisionRationaleDialog
          open={!!pendingContractToggle}
          onOpenChange={(o) => !o && setPendingContractToggle(null)}
          title={pendingContractToggle?.newStatus === "active" ? "Activate contract" : "Deactivate contract"}
          description={pendingContractToggle ? `Switch "${pendingContractToggle.contract.name}" to ${pendingContractToggle.newStatus}. Add a one-sentence reason for the decision log.` : ""}
          actionLabel={pendingContractToggle?.newStatus === "active" ? "Activate" : "Deactivate"}
          isPending={updateContractMutation.isPending}
          onConfirm={(decision) => {
            if (!pendingContractToggle) return;
            updateContractMutation.mutate(
              { id: pendingContractToggle.contract.id, data: { status: pendingContractToggle.newStatus }, decision },
              { onSuccess: () => setPendingContractToggle(null) },
            );
          }}
        />
      </div>
    </div>
  );
}

function BrandFormDialog({
  open,
  onOpenChange,
  title,
  description,
  organizations,
  initialData,
  onSubmit,
  isPending,
  isOwner,
  initialTab = "general",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  organizations: Organization[];
  initialData?: Brand;
  onSubmit: (data: BrandPayload) => void;
  isPending: boolean;
  isOwner: boolean;
  initialTab?: string;
}) {
  const { toast } = useToast();
  const [formTab, setFormTab] = useState("general");
  const [form, setForm] = useState({
    name: "",
    description: "",
    organizationId: "",
    status: "active",
    logoUrl: "",
    primaryColor: "#6366f1",
    secondaryColor: "#ec4899",
    fontFamily: "Figtree",
    networkDisplayName: "Dot",
    esimAllowance: 0,
  });
  const [serviceProfileIds, setServiceProfileIds] = useState<string[]>([]);
  const [profanityError, setProfanityError] = useState("");

  // Pull all active service profiles + this brand's current allowed/permitted profiles.
  // The slim catalog is auth-only; the brand-allowed list is Owner-only on the
  // server, so non-owners see the tab in read-only mode without that data.
  const { data: allProfiles = [] } = useQuery<ServiceProfile[]>({
    queryKey: ["/api/service-profiles"],
    enabled: open,
  });
  const { data: brandProfileInfo } = useQuery<{ allowedIds: string[]; allowedByContracts: string[] }>({
    queryKey: ["/api/admin/brands", initialData?.id, "service-profiles"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/brands/${initialData!.id}/service-profiles`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load brand service profiles");
      return res.json();
    },
    enabled: open && !!initialData?.id,
  });

  useEffect(() => {
    if (brandProfileInfo) setServiceProfileIds(brandProfileInfo.allowedIds || []);
  }, [brandProfileInfo]);
  const profanityFilter = useMemo(() => new Filter(), []);
  const [currentTime, setCurrentTime] = useState(new Date());

  useEffect(() => {
    if (!open) return;
    setCurrentTime(new Date());
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, [open]);

  const resetForm = () => {
    if (initialData) {
      setForm({
        name: initialData.name,
        description: initialData.description || "",
        organizationId: initialData.organizationId || "",
        status: initialData.status || "active",
        logoUrl: initialData.logoUrl || "",
        primaryColor: initialData.primaryColor || "#6366f1",
        secondaryColor: initialData.secondaryColor || "#ec4899",
        fontFamily: initialData.fontFamily || "Figtree",
        networkDisplayName: initialData.networkDisplayName || "Dot",
        esimAllowance: initialData.esimAllowance ?? 0,
      });
    } else {
      setForm({
        name: "", description: "", organizationId: "", status: "active",
        logoUrl: "", primaryColor: "#6366f1", secondaryColor: "#ec4899",
        fontFamily: "Figtree", networkDisplayName: "Dot", esimAllowance: 0,
      });
    }
    setFormTab(initialTab);
    setProfanityError("");
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 500 * 1024) {
      toast({ title: "Error", description: "Logo file must be under 500KB", variant: "destructive" });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setForm({ ...form, logoUrl: reader.result as string });
    };
    reader.readAsDataURL(file);
  };

  const fontOptions = [
    "Figtree", "Inter", "Roboto", "Open Sans", "Lato", "Montserrat", "Poppins",
    "Nunito", "Raleway", "Source Sans Pro", "Ubuntu", "Oswald", "Playfair Display",
  ];

  return (
    <Dialog open={open} onOpenChange={(val) => { if (!val) onOpenChange(false); else { resetForm(); onOpenChange(true); } }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" onOpenAutoFocus={() => resetForm()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <Tabs value={formTab} onValueChange={setFormTab} className="w-full">
          <TabsList className={`flex w-full flex-wrap justify-start h-auto sm:grid sm:h-10 ${initialData?.id ? "sm:grid-cols-6" : "sm:grid-cols-5"}`}>
            <TabsTrigger value="general" className="text-xs">
              <Building className="h-3 w-3 mr-1" />
              General
            </TabsTrigger>
            <TabsTrigger value="branding" className="text-xs">
              <Palette className="h-3 w-3 mr-1" />
              Brand Book
            </TabsTrigger>
            <TabsTrigger value="display" className="text-xs">
              <Smartphone className="h-3 w-3 mr-1" />
              Display Name
            </TabsTrigger>
            <TabsTrigger value="esim" className="text-xs">
              <Wifi className="h-3 w-3 mr-1" />
              eSIM
            </TabsTrigger>
            <TabsTrigger value="service-profiles" className="text-xs" data-testid="tab-service-profiles">
              <Shield className="h-3 w-3 mr-1" />
              Service Profiles
            </TabsTrigger>
            {initialData?.id && (
              <TabsTrigger value="exclusions" className="text-xs" data-testid="tab-network-exclusions">
                <Radio className="h-3 w-3 mr-1" />
                Exclusions
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="general" className="space-y-4 mt-4">
            <div>
              <Label>Brand Name *</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g., Dot Mobile" />
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Brief description of this brand" rows={3} />
            </div>
            <div>
              <Label>Organization</Label>
              <Select value={form.organizationId || "none"} onValueChange={(val) => setForm({ ...form, organizationId: val === "none" ? "" : val })}>
                <SelectTrigger>
                  <SelectValue placeholder="Select organization" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No Organization</SelectItem>
                  {organizations.map(org => (
                    <SelectItem key={org.id} value={org.id}>{org.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(val) => setForm({ ...form, status: val })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                  <SelectItem value="suspended">Suspended</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </TabsContent>

          <TabsContent value="branding" className="space-y-4 mt-4">
            {open && <BrandImportDraft onApply={suggestions => setForm(old => ({
              ...old,
              logoUrl: suggestions.logoUrl ?? old.logoUrl,
              primaryColor: suggestions.primaryColor ?? old.primaryColor,
              secondaryColor: suggestions.secondaryColor ?? old.secondaryColor,
              fontFamily: suggestions.fontFamily ?? old.fontFamily,
            }))} />}
            <div>
              <Label className="flex items-center gap-2 mb-2">
                <Image className="h-4 w-4" />
                Brand Logo
              </Label>
              <div className="flex items-center gap-4">
                <div className="w-20 h-20 rounded-lg border-2 border-dashed border-muted-foreground/30 flex items-center justify-center overflow-hidden bg-muted">
                  {form.logoUrl ? (
                    <img src={form.logoUrl} alt="Logo" className="w-full h-full object-contain" />
                  ) : (
                    <Image className="h-8 w-8 text-muted-foreground/40" />
                  )}
                </div>
                <div className="flex flex-col gap-2">
                  <label className="cursor-pointer">
                    <input type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} />
                    <span className="inline-flex items-center gap-1 px-3 py-1.5 text-sm font-medium border rounded-md hover:bg-accent transition-colors">
                      <Upload className="h-3 w-3" />
                      Upload Logo
                    </span>
                  </label>
                  {form.logoUrl && (
                    <Button variant="ghost" size="sm" className="justify-start text-red-500 hover:text-red-700 px-3" onClick={() => setForm({ ...form, logoUrl: "" })}>
                      <Trash2 className="h-3 w-3 mr-1" />
                      Remove
                    </Button>
                  )}
                  <p className="text-xs text-muted-foreground">Max 500KB. PNG, JPG, or SVG.</p>
                </div>
              </div>
            </div>

            <Separator />

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="flex items-center gap-2 mb-2">Primary Color</Label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={form.primaryColor}
                    onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    className="w-10 h-10 rounded border cursor-pointer"
                  />
                  <Input
                    value={form.primaryColor}
                    onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    placeholder="#6366f1"
                    className="font-mono text-sm"
                  />
                </div>
              </div>
              <div>
                <Label className="flex items-center gap-2 mb-2">Secondary Color</Label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={form.secondaryColor}
                    onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })}
                    className="w-10 h-10 rounded border cursor-pointer"
                  />
                  <Input
                    value={form.secondaryColor}
                    onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })}
                    placeholder="#ec4899"
                    className="font-mono text-sm"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 mt-2">
              <div className="flex gap-1">
                <div className="w-6 h-6 rounded" style={{ backgroundColor: form.primaryColor }} />
                <div className="w-6 h-6 rounded" style={{ backgroundColor: form.secondaryColor }} />
              </div>
              <span className="text-xs text-muted-foreground">Color preview</span>
            </div>

            <Separator />

            <div>
              <Label className="flex items-center gap-2 mb-2">
                <Type className="h-4 w-4" />
                Font Family
              </Label>
              <Select value={form.fontFamily} onValueChange={(val) => setForm({ ...form, fontFamily: val })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {fontOptions.map(font => (
                    <SelectItem key={font} value={font}>
                      <span style={{ fontFamily: font }}>{font}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1" style={{ fontFamily: form.fontFamily }}>
                The quick brown fox jumps over the lazy dog
              </p>
            </div>
          </TabsContent>

          <TabsContent value="display" className="space-y-4 mt-4">
            <div>
              <Label className="flex items-center gap-2 mb-2">
                <Smartphone className="h-4 w-4" />
                Network Display Name
              </Label>
              <p className="text-xs text-muted-foreground mb-3">
                This name appears in the carrier/network area of subscribers' devices. Maximum 15 characters.
              </p>
              <div className="relative">
                <Input
                  value={form.networkDisplayName}
                  onChange={(e) => {
                    if (e.target.value.length <= 15) {
                      const value = e.target.value;
                      setForm({ ...form, networkDisplayName: value });
                      if (value.trim() && profanityFilter.isProfane(value)) {
                        setProfanityError("Network display name contains inappropriate language");
                      } else {
                        setProfanityError("");
                      }
                    }
                  }}
                  placeholder="e.g., Dot"
                  maxLength={15}
                  className={profanityError ? "border-red-500" : ""}
                />
                <span className={`absolute right-3 top-1/2 -translate-y-1/2 text-xs ${form.networkDisplayName.length >= 15 ? 'text-red-500 font-medium' : 'text-muted-foreground'}`}>
                  {form.networkDisplayName.length}/15
                </span>
              </div>
              {profanityError && (
                <p className="text-xs text-red-500 mt-1">{profanityError}</p>
              )}
            </div>

            <div className="flex justify-center mt-4">
              <div className="relative w-[200px] h-[400px] rounded-[2rem] border-4 border-slate-800 bg-gradient-to-b from-sky-400 to-sky-200 shadow-xl overflow-hidden">
                <div className="absolute top-0 left-1/2 -translate-x-1/2 w-20 h-5 bg-slate-800 rounded-b-xl" />

                <div className="flex items-center justify-between px-4 pt-7 pb-1">
                  <div className="flex items-center gap-1">
                    <span
                      className="text-[11px] font-semibold text-white drop-shadow-sm truncate max-w-[90px]"
                      style={{ fontFamily: form.fontFamily }}
                    >
                      {form.networkDisplayName || "Dot"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Signal className="h-3 w-3 text-white" />
                    <Wifi className="h-3 w-3 text-white" />
                    <Battery className="h-3 w-3 text-white" />
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center mt-16">
                  <p className="text-white text-4xl font-light drop-shadow" style={{ fontFamily: form.fontFamily }}>
                    {currentTime.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                  </p>
                  <p className="text-white/80 text-xs mt-1" style={{ fontFamily: form.fontFamily }}>
                    {currentTime.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
                  </p>
                </div>

                {form.logoUrl && (
                  <div className="absolute bottom-16 left-1/2 -translate-x-1/2">
                    <img src={form.logoUrl} alt="Logo" className="w-10 h-10 object-contain rounded" />
                  </div>
                )}

                <div className="absolute bottom-0 left-0 right-0 h-4 flex justify-center">
                  <div className="w-24 h-1 bg-white/60 rounded-full mt-1" />
                </div>
              </div>
            </div>
            <p className="text-center text-xs text-muted-foreground">
              Live preview of how the network name appears on a device
            </p>
          </TabsContent>

          <TabsContent value="esim" className="space-y-4 mt-4">
            <div>
              <Label className="flex items-center gap-2 mb-2">
                <Wifi className="h-4 w-4" />
                eSIM Inventory Allowance
              </Label>
              <p className="text-xs text-muted-foreground mb-3">
                Set the maximum number of eSIMs that can be allocated to this brand. Range: 0–100.
              </p>
              <div className="flex items-center gap-4">
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={form.esimAllowance}
                  onChange={(e) => {
                    const val = parseInt(e.target.value) || 0;
                    setForm({ ...form, esimAllowance: Math.min(100, Math.max(0, val)) });
                  }}
                  className="w-32"
                />
                <div className="flex-1">
                  <div className="h-2 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${form.esimAllowance}%`,
                        backgroundColor: form.esimAllowance > 80 ? '#ef4444' : form.esimAllowance > 50 ? '#f59e0b' : '#22c55e',
                      }}
                    />
                  </div>
                  <div className="flex justify-between text-xs text-muted-foreground mt-1">
                    <span>0</span>
                    <span>{form.esimAllowance} / 100 eSIMs</span>
                    <span>100</span>
                  </div>
                </div>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="service-profiles" className="space-y-4 mt-4">
            <div>
              <Label className="flex items-center gap-2 mb-2">
                <Shield className="h-4 w-4" />
                Allowed Service Profiles
                {!isOwner && (
                  <Badge variant="outline" className="ml-2 text-[10px] py-0">Read-only · Owner edits</Badge>
                )}
              </Label>
              <p className="text-xs text-muted-foreground mb-3">
                {isOwner
                  ? "Pick which Service Profiles this brand may use when creating plans. Selection is limited to profiles permitted by this brand's wholesale contracts."
                  : "Service Profiles this brand is currently allowed to use when creating plans. Only an Owner can change this list."}
                {isOwner && !initialData && " Save the brand first, then return here to assign profiles."}
              </p>

              {!initialData ? (
                <div className="rounded-md border bg-muted/40 p-4 text-sm text-muted-foreground">
                  Allowed profiles can be selected after the brand is created and at least one
                  wholesale contract has been added.
                </div>
              ) : !isOwner ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[320px] overflow-y-auto rounded-md border p-3">
                  {allProfiles
                    .filter((p) => p.isActive)
                    .sort((a, b) => `${a.country} ${a.name}`.localeCompare(`${b.country} ${b.name}`))
                    .map((p) => {
                      const checked = serviceProfileIds.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className="flex items-start gap-2 rounded-md border p-2 opacity-90 cursor-not-allowed"
                          data-testid={`brand-profile-${p.code}`}
                        >
                          <Checkbox checked={checked} disabled />
                          <div className="text-sm">
                            <div className="font-medium flex items-center gap-1">
                              {p.name}
                              <Badge variant="outline" className="text-[10px] py-0">{p.country}</Badge>
                            </div>
                            <div className="text-xs text-muted-foreground">{p.code}</div>
                          </div>
                        </label>
                      );
                    })}
                </div>
              ) : (brandProfileInfo?.allowedByContracts?.length ?? 0) === 0 ? (
                <div className="rounded-md border bg-muted/40 p-4 text-sm text-muted-foreground">
                  No service profiles are permitted yet. Tag this brand's wholesale contracts with
                  service profiles first.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[320px] overflow-y-auto rounded-md border p-3">
                  {allProfiles
                    .filter((p) => p.isActive)
                    .sort((a, b) => `${a.country} ${a.name}`.localeCompare(`${b.country} ${b.name}`))
                    .map((p) => {
                      const permitted = brandProfileInfo?.allowedByContracts?.includes(p.id);
                      const checked = serviceProfileIds.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className={`flex items-start gap-2 rounded-md border p-2 ${
                            permitted ? "cursor-pointer hover:bg-accent" : "opacity-50 cursor-not-allowed"
                          }`}
                          data-testid={`brand-profile-${p.code}`}
                        >
                          <Checkbox
                            checked={checked}
                            disabled={!permitted}
                            onCheckedChange={(v) => {
                              if (!permitted) return;
                              setServiceProfileIds((prev) =>
                                v ? Array.from(new Set([...prev, p.id])) : prev.filter((id) => id !== p.id)
                              );
                            }}
                          />
                          <div className="text-sm">
                            <div className="font-medium flex items-center gap-1">
                              {p.name}
                              <Badge variant="outline" className="text-[10px] py-0">{p.country}</Badge>
                            </div>
                            <div className="text-xs text-muted-foreground">{p.code}</div>
                            {!permitted && (
                              <div className="text-xs text-amber-600">Not permitted by any contract</div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                </div>
              )}
            </div>
          </TabsContent>

          {initialData?.id && (
            <TabsContent value="exclusions" className="space-y-4 mt-4">
              <BrandExclusionMcpConfig brandId={initialData.id} />
            </TabsContent>
          )}
        </Tabs>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4 mr-1" />
            Cancel
          </Button>
          <Button
            onClick={() => {
              if (!form.name.trim()) {
                toast({ title: "Error", description: "Brand name is required", variant: "destructive" });
                setFormTab("general");
                return;
              }
              if (form.networkDisplayName.length > 15) {
                toast({ title: "Error", description: "Network display name must be 15 characters or fewer", variant: "destructive" });
                setFormTab("display");
                return;
              }
              if (form.networkDisplayName.trim() && profanityFilter.isProfane(form.networkDisplayName)) {
                toast({ title: "Error", description: "Network display name contains inappropriate language", variant: "destructive" });
                setFormTab("display");
                return;
              }
              if (form.esimAllowance < 0 || form.esimAllowance > 100) {
                toast({ title: "Error", description: "eSIM allowance must be between 0 and 100", variant: "destructive" });
                setFormTab("esim");
                return;
              }
              const payload: BrandPayload = {
                name: form.name.trim(),
                description: form.description.trim() || null,
                organizationId: form.organizationId || null,
                status: form.status,
                logoUrl: form.logoUrl || null,
                primaryColor: form.primaryColor || null,
                secondaryColor: form.secondaryColor || null,
                fontFamily: form.fontFamily || null,
                networkDisplayName: form.networkDisplayName || null,
                esimAllowance: form.esimAllowance,
              };
              // Only Owners can carry the service-profile association; we omit
              // the field for non-owners (the tab is hidden for them) and on
              // brand-create (allowed list requires contracts to exist first).
              if (isOwner && initialData) {
                payload._serviceProfileIds = serviceProfileIds;
              }
              onSubmit(payload);
            }}
            disabled={isPending}
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            {initialData ? "Save Changes" : "Create Brand"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ContractFormDialog({
  open,
  onOpenChange,
  title,
  description,
  brands,
  suppliers,
  serviceTemplates,
  businessPlans,
  initialData,
  onSubmit,
  isPending,
  isOwner,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  brands: Brand[];
  suppliers: ImsiProvider[];
  serviceTemplates: ServiceTemplate[];
  businessPlans: BusinessPlan[];
  initialData?: WholesaleContract;
  onSubmit: (data: ContractPayload) => void;
  isPending: boolean;
  isOwner: boolean;
}) {
  const { toast } = useToast();
  const [importing, setImporting] = useState(false);
  const [form, setForm] = useState({
    name: "",
    brandId: "",
    supplierId: "",
    contractType: "standard",
    status: "active",
    effectiveDate: "",
    expirationDate: "",
    serviceTemplateId: "",
    notes: "",
    platformCostPerMember: "",
    softwareSupportCostPerSubscriber: "",
    supportOtherCostPerSubscriber: "",
    hostNetworkCostPerSub: "",
    dataWholesaleCostPerGB: "",
    paymentProcessingFeePct: "",
    acquisitionCostPerSubscriber: "",
    acquisitionCostPerMember: "",
    basic30Cost: "",
    full30Cost: "",
    basic365Cost: "",
    full365Cost: "",
  });
  const [serviceProfileIds, setServiceProfileIds] = useState<string[]>([]);

  // Slim catalog of active profiles is auth-only; the contract's permission
  // set is Owner-only. Both are skipped for non-owners — the section renders
  // a read-only placeholder for them (see below).
  const { data: allProfiles = [] } = useQuery<ServiceProfile[]>({
    queryKey: ["/api/service-profiles"],
    enabled: open,
  });
  const { data: contractProfiles } = useQuery<{ serviceProfileIds: string[] }>({
    queryKey: ["/api/admin/wholesale-contracts", initialData?.id, "service-profiles"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/wholesale-contracts/${initialData!.id}/service-profiles`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load contract service profiles");
      return res.json();
    },
    enabled: open && !!initialData?.id,
  });

  useEffect(() => {
    if (contractProfiles) setServiceProfileIds(contractProfiles.serviceProfileIds || []);
  }, [contractProfiles]);
  useEffect(() => {
    if (open && !initialData) setServiceProfileIds([]);
  }, [open, initialData]);

  const resetForm = () => {
    if (initialData) {
      const cc = initialData.costConfig || {};
      setForm({
        name: initialData.name,
        brandId: initialData.brandId || "",
        supplierId: initialData.supplierId || "",
        contractType: initialData.contractType || "standard",
        status: initialData.status || "active",
        effectiveDate: initialData.effectiveDate || "",
        expirationDate: initialData.expirationDate || "",
        serviceTemplateId: initialData.serviceTemplateId ? String(initialData.serviceTemplateId) : "",
        notes: initialData.notes || "",
        platformCostPerMember: cc.platformCostPerMember != null ? String(cc.platformCostPerMember) : "",
        softwareSupportCostPerSubscriber: cc.softwareSupportCostPerSubscriber != null ? String(cc.softwareSupportCostPerSubscriber) : "",
        supportOtherCostPerSubscriber: cc.supportOtherCostPerSubscriber != null ? String(cc.supportOtherCostPerSubscriber) : "",
        hostNetworkCostPerSub: cc.hostNetworkCostPerSub != null ? String(cc.hostNetworkCostPerSub) : "",
        dataWholesaleCostPerGB: cc.dataWholesaleCostPerGB != null ? String(cc.dataWholesaleCostPerGB) : "",
        paymentProcessingFeePct: cc.paymentProcessingFeePct != null ? String(cc.paymentProcessingFeePct) : "",
        acquisitionCostPerSubscriber: cc.acquisitionCostPerSubscriber != null ? String(cc.acquisitionCostPerSubscriber) : "",
        acquisitionCostPerMember: cc.acquisitionCostPerMember != null ? String(cc.acquisitionCostPerMember) : "",
        basic30Cost: cc.basic30Cost != null ? String(cc.basic30Cost) : "",
        full30Cost: cc.full30Cost != null ? String(cc.full30Cost) : "",
        basic365Cost: cc.basic365Cost != null ? String(cc.basic365Cost) : "",
        full365Cost: cc.full365Cost != null ? String(cc.full365Cost) : "",
      });
    } else {
      setForm({
        name: "", brandId: "", supplierId: "", contractType: "standard", status: "active",
        effectiveDate: "", expirationDate: "", serviceTemplateId: "", notes: "",
        platformCostPerMember: "", softwareSupportCostPerSubscriber: "",
        supportOtherCostPerSubscriber: "", hostNetworkCostPerSub: "",
        dataWholesaleCostPerGB: "", paymentProcessingFeePct: "",
        acquisitionCostPerSubscriber: "", acquisitionCostPerMember: "",
        basic30Cost: "", full30Cost: "", basic365Cost: "", full365Cost: "",
      });
    }
  };

  const importFromBusinessPlan = async (planId: string) => {
    if (!planId) return;
    setImporting(true);
    try {
      const res = await apiRequest("POST", `/api/admin/wholesale-contracts/import-from-business-plan/${planId}`);
      const data = await res.json();
      if (data?.costConfig) {
        const cc = data.costConfig;
        setForm(prev => ({
          ...prev,
          platformCostPerMember: cc.platformCostPerMember != null ? String(cc.platformCostPerMember) : prev.platformCostPerMember,
          softwareSupportCostPerSubscriber: cc.softwareSupportCostPerSubscriber != null ? String(cc.softwareSupportCostPerSubscriber) : prev.softwareSupportCostPerSubscriber,
          supportOtherCostPerSubscriber: cc.supportOtherCostPerSubscriber != null ? String(cc.supportOtherCostPerSubscriber) : prev.supportOtherCostPerSubscriber,
          hostNetworkCostPerSub: cc.hostNetworkCostPerSub != null ? String(cc.hostNetworkCostPerSub) : prev.hostNetworkCostPerSub,
          dataWholesaleCostPerGB: cc.dataWholesaleCostPerGB != null ? String(cc.dataWholesaleCostPerGB) : prev.dataWholesaleCostPerGB,
          paymentProcessingFeePct: cc.paymentProcessingFeePct != null ? String(cc.paymentProcessingFeePct) : prev.paymentProcessingFeePct,
          acquisitionCostPerSubscriber: cc.acquisitionCostPerSubscriber != null ? String(cc.acquisitionCostPerSubscriber) : prev.acquisitionCostPerSubscriber,
          acquisitionCostPerMember: cc.acquisitionCostPerMember != null ? String(cc.acquisitionCostPerMember) : prev.acquisitionCostPerMember,
          basic30Cost: cc.basic30Cost != null ? String(cc.basic30Cost) : prev.basic30Cost,
          full30Cost: cc.full30Cost != null ? String(cc.full30Cost) : prev.full30Cost,
          basic365Cost: cc.basic365Cost != null ? String(cc.basic365Cost) : prev.basic365Cost,
          full365Cost: cc.full365Cost != null ? String(cc.full365Cost) : prev.full365Cost,
        }));
        toast({ title: "Imported", description: `Cost data imported from "${data.sourcePlan}".` });
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message || "Failed to import costs", variant: "destructive" });
    } finally {
      setImporting(false);
    }
  };

  const buildCostConfig = () => {
    const costConfig: Record<string, number> = {};
    const costFields = [
      "platformCostPerMember", "softwareSupportCostPerSubscriber", "supportOtherCostPerSubscriber",
      "hostNetworkCostPerSub", "dataWholesaleCostPerGB", "paymentProcessingFeePct",
      "acquisitionCostPerSubscriber", "acquisitionCostPerMember",
      "basic30Cost", "full30Cost", "basic365Cost", "full365Cost",
    ] as const;
    for (const field of costFields) {
      const val = parseFloat(form[field]);
      if (!isNaN(val)) costConfig[field] = val;
    }
    return costConfig;
  };

  return (
    <Dialog open={open} onOpenChange={(val) => { if (!val) onOpenChange(false); else { resetForm(); onOpenChange(true); } }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" onOpenAutoFocus={() => resetForm()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Contract Name *</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g., Standard Wholesale Agreement" />
            </div>
            <div>
              <Label>Contract Type</Label>
              <Select value={form.contractType} onValueChange={(val) => setForm({ ...form, contractType: val })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard</SelectItem>
                  <SelectItem value="premium">Premium</SelectItem>
                  <SelectItem value="enterprise">Enterprise</SelectItem>
                  <SelectItem value="custom">Custom</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Brand *</Label>
              <Select value={form.brandId || "none"} onValueChange={(val) => setForm({ ...form, brandId: val === "none" ? "" : val })}>
                <SelectTrigger>
                  <SelectValue placeholder="Select brand" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Select Brand</SelectItem>
                  {brands.filter(b => b.status === "active").map(b => (
                    <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Supplier (IMSI Provider)</Label>
              <Select value={form.supplierId || "none"} onValueChange={(val) => setForm({ ...form, supplierId: val === "none" ? "" : val })}>
                <SelectTrigger>
                  <SelectValue placeholder="Select supplier" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No Supplier</SelectItem>
                  {suppliers.filter(s => s.isActive).map(s => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Service Template</Label>
              <Select value={form.serviceTemplateId || "none"} onValueChange={(val) => setForm({ ...form, serviceTemplateId: val === "none" ? "" : val })}>
                <SelectTrigger>
                  <SelectValue placeholder="Select template" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No Template</SelectItem>
                  {serviceTemplates.map(t => (
                    <SelectItem key={t.id} value={String(t.id)}>{t.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(val) => setForm({ ...form, status: val })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                  <SelectItem value="expired">Expired</SelectItem>
                  <SelectItem value="draft">Draft</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Effective Date</Label>
              <Input type="date" value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} />
            </div>
            <div>
              <Label>Expiration Date</Label>
              <Input type="date" value={form.expirationDate} onChange={(e) => setForm({ ...form, expirationDate: e.target.value })} />
            </div>
          </div>

          <Separator />

          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-foreground flex items-center gap-2">
                <DollarSign className="h-4 w-4 text-green-600" />
                Cost Configuration (Wholesale)
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Supplier cost basis that feeds into business planning and P&L calculations.
              </p>
            </div>
            {businessPlans.length > 0 && (
              <Select onValueChange={(val) => importFromBusinessPlan(val)}>
                <SelectTrigger className="w-[240px]">
                  <SelectValue placeholder="Import from Business Plan..." />
                </SelectTrigger>
                <SelectContent>
                  {businessPlans.map(bp => (
                    <SelectItem key={bp.id} value={String(bp.id)}>
                      <span className="flex items-center gap-1">
                        <Copy className="h-3 w-3" />
                        {bp.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {importing && (
            <div className="flex items-center justify-center py-2">
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
              <span className="text-sm text-muted-foreground">Importing cost data...</span>
            </div>
          )}

          <div className="space-y-3">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Per-Unit Costs</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Host Network Cost / Subscriber</Label>
                <Input type="number" step="0.01" value={form.hostNetworkCostPerSub} onChange={(e) => setForm({ ...form, hostNetworkCostPerSub: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Data Wholesale Cost / GB</Label>
                <Input type="number" step="0.01" value={form.dataWholesaleCostPerGB} onChange={(e) => setForm({ ...form, dataWholesaleCostPerGB: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Platform Cost / Member</Label>
                <Input type="number" step="0.01" value={form.platformCostPerMember} onChange={(e) => setForm({ ...form, platformCostPerMember: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Software Support / Subscriber</Label>
                <Input type="number" step="0.01" value={form.softwareSupportCostPerSubscriber} onChange={(e) => setForm({ ...form, softwareSupportCostPerSubscriber: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Other Support / Subscriber</Label>
                <Input type="number" step="0.01" value={form.supportOtherCostPerSubscriber} onChange={(e) => setForm({ ...form, supportOtherCostPerSubscriber: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Payment Processing Fee %</Label>
                <Input type="number" step="0.01" value={form.paymentProcessingFeePct} onChange={(e) => setForm({ ...form, paymentProcessingFeePct: e.target.value })} placeholder="0.00" />
              </div>
            </div>

            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mt-4">Acquisition Costs</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Acquisition Cost / Subscriber</Label>
                <Input type="number" step="0.01" value={form.acquisitionCostPerSubscriber} onChange={(e) => setForm({ ...form, acquisitionCostPerSubscriber: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Acquisition Cost / Member</Label>
                <Input type="number" step="0.01" value={form.acquisitionCostPerMember} onChange={(e) => setForm({ ...form, acquisitionCostPerMember: e.target.value })} placeholder="0.00" />
              </div>
            </div>

            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mt-4">Membership COGS</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Basic 30-Day Cost</Label>
                <Input type="number" step="0.01" value={form.basic30Cost} onChange={(e) => setForm({ ...form, basic30Cost: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Full 30-Day Cost</Label>
                <Input type="number" step="0.01" value={form.full30Cost} onChange={(e) => setForm({ ...form, full30Cost: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Basic 365-Day Cost</Label>
                <Input type="number" step="0.01" value={form.basic365Cost} onChange={(e) => setForm({ ...form, basic365Cost: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Full 365-Day Cost</Label>
                <Input type="number" step="0.01" value={form.full365Cost} onChange={(e) => setForm({ ...form, full365Cost: e.target.value })} placeholder="0.00" />
              </div>
            </div>
          </div>

          <Separator />

          <div>
            <Label className="flex items-center gap-2 mb-2">
              <Shield className="h-4 w-4" />
              Permitted Service Profiles
              {!isOwner && (
                <Badge variant="outline" className="ml-2 text-[10px] py-0">Read-only · Owner edits</Badge>
              )}
            </Label>
            <p className="text-xs text-muted-foreground mb-3">
              {isOwner
                ? "Tag the Dot Service Profiles this supplier permits under this contract. Brands tied to this contract can offer plans tagged with these profiles."
                : "Dot Service Profiles this supplier permits under this contract. Only an Owner can change this list."}
            </p>
            {allProfiles.filter((p) => p.isActive).length === 0 ? (
              <div className="rounded-md border bg-muted/40 p-4 text-sm text-muted-foreground">
                No active service profiles available.{isOwner && " Create some on the Service Profiles page first."}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[260px] overflow-y-auto rounded-md border p-3">
                {allProfiles
                  .filter((p) => p.isActive)
                  .sort((a, b) => `${a.country} ${a.name}`.localeCompare(`${b.country} ${b.name}`))
                  .map((p) => {
                    const checked = serviceProfileIds.includes(p.id);
                    return (
                      <label
                        key={p.id}
                        className={`flex items-start gap-2 rounded-md border p-2 ${
                          isOwner ? "cursor-pointer hover:bg-accent" : "cursor-not-allowed opacity-90"
                        }`}
                        data-testid={`contract-profile-${p.code}`}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={!isOwner}
                          onCheckedChange={(v) => {
                            if (!isOwner) return;
                            setServiceProfileIds((prev) =>
                              v ? Array.from(new Set([...prev, p.id])) : prev.filter((id) => id !== p.id)
                            );
                          }}
                        />
                        <div className="text-sm">
                          <div className="font-medium flex items-center gap-1">
                            {p.name}
                            <Badge variant="outline" className="text-[10px] py-0">{p.country}</Badge>
                          </div>
                          <div className="text-xs text-muted-foreground">{p.code}</div>
                        </div>
                      </label>
                    );
                  })}
              </div>
            )}
          </div>

          <Separator />

          <div>
            <Label>Notes</Label>
            <Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Additional contract notes, terms, or conditions..." rows={3} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4 mr-1" />
            Cancel
          </Button>
          <Button
            onClick={() => {
              if (!form.name.trim()) {
                toast({ title: "Error", description: "Contract name is required", variant: "destructive" });
                return;
              }
              if (!form.brandId) {
                toast({ title: "Error", description: "Brand is required", variant: "destructive" });
                return;
              }
              const payload: ContractPayload = {
                name: form.name.trim(),
                brandId: form.brandId,
                supplierId: form.supplierId || null,
                contractType: form.contractType,
                status: form.status,
                effectiveDate: form.effectiveDate || null,
                expirationDate: form.expirationDate || null,
                serviceTemplateId: form.serviceTemplateId ? parseInt(form.serviceTemplateId) : null,
                costConfig: buildCostConfig(),
                notes: form.notes.trim() || null,
              };
              // Service-profile permission set is Owner-only on the backend; we
              // omit the field for non-owners so the route doesn't silently drop
              // a value the user can't actually edit anyway.
              if (isOwner) {
                payload._serviceProfileIds = serviceProfileIds;
              }
              onSubmit(payload);
            }}
            disabled={isPending}
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            {initialData ? "Save Changes" : "Create Contract"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface NetBrand {
  id: string;
  name: string;
}

const SBC_NODES = [
  { id: "nj_primary", label: "NJ - Primary", location: "New Jersey" },
  { id: "nj_secondary", label: "NJ - Secondary (Redundant)", location: "New Jersey" },
  { id: "ca_primary", label: "CA - Primary", location: "California" },
  { id: "ca_secondary", label: "CA - Secondary (Redundant)", location: "California" },
];

function NetworkConfigFormDialog({
  open,
  onOpenChange,
  brands,
  onSubmit,
  isPending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  brands: NetBrand[];
  onSubmit: (data: any) => void;
  isPending: boolean;
}) {
  const { toast } = useToast();
  const [configType, setConfigType] = useState("ip_range");
  const [form, setForm] = useState({
    name: "",
    brandId: "",
    notes: "",
    cidr: "",
    description: "",
    portNumber: "",
    protocol: "TCP",
    direction: "inbound",
    portDescription: "",
    pcscf: "",
    icscf: "",
    scscf: "",
    imsDomain: "",
    sbcNodes: SBC_NODES.map(n => ({ ...n, ip: "", port: "", enabled: true })),
  });

  const resetForm = () => {
    setConfigType("ip_range");
    setForm({
      name: "", brandId: "", notes: "", cidr: "", description: "",
      portNumber: "", protocol: "TCP", direction: "inbound", portDescription: "",
      pcscf: "", icscf: "", scscf: "", imsDomain: "",
      sbcNodes: SBC_NODES.map(n => ({ ...n, ip: "", port: "", enabled: true })),
    });
  };

  const buildConfig = () => {
    switch (configType) {
      case "ip_range":
        return { cidr: form.cidr, description: form.description };
      case "port_config":
        return { port: parseInt(form.portNumber) || 0, protocol: form.protocol, direction: form.direction, description: form.portDescription };
      case "ims_config":
        return { pcscf: form.pcscf, icscf: form.icscf, scscf: form.scscf, domain: form.imsDomain };
      case "peering_sbc":
        return { nodes: form.sbcNodes.map(n => ({ id: n.id, label: n.label, location: n.location, ip: n.ip, port: n.port, enabled: n.enabled })) };
      default:
        return {};
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) resetForm(); onOpenChange(o); }}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Network className="h-5 w-5" />
            Add Network Configuration
          </DialogTitle>
          <DialogDescription>Add a new network configuration entry for a brand.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Brand *</Label>
              <Select value={form.brandId} onValueChange={(v) => setForm({ ...form, brandId: v })}>
                <SelectTrigger>
                  <SelectValue placeholder="Select brand" />
                </SelectTrigger>
                <SelectContent>
                  {brands.map(b => (
                    <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Configuration Type *</Label>
              <Select value={configType} onValueChange={setConfigType}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ip_range">IP Range</SelectItem>
                  <SelectItem value="port_config">Port Configuration</SelectItem>
                  <SelectItem value="ims_config">IMS Configuration</SelectItem>
                  <SelectItem value="peering_sbc">Peering / SBC</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label>Name *</Label>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g., Signaling Subnet, SIP Port, Primary IMS..." />
          </div>

          {configType === "ip_range" && (
            <div className="space-y-3 border rounded-lg p-4">
              <h4 className="font-medium text-sm flex items-center gap-2"><Network className="h-4 w-4" /> IP Range Details</h4>
              <div>
                <Label>CIDR Block</Label>
                <Input value={form.cidr} onChange={(e) => setForm({ ...form, cidr: e.target.value })} placeholder="e.g., 10.0.1.0/24" />
              </div>
              <div>
                <Label>Description</Label>
                <Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="e.g., Voice signaling network" />
              </div>
            </div>
          )}

          {configType === "port_config" && (
            <div className="space-y-3 border rounded-lg p-4">
              <h4 className="font-medium text-sm flex items-center gap-2"><Server className="h-4 w-4" /> Port Details</h4>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <Label>Port Number</Label>
                  <Input type="number" value={form.portNumber} onChange={(e) => setForm({ ...form, portNumber: e.target.value })} placeholder="5060" />
                </div>
                <div>
                  <Label>Protocol</Label>
                  <Select value={form.protocol} onValueChange={(v) => setForm({ ...form, protocol: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="TCP">TCP</SelectItem>
                      <SelectItem value="UDP">UDP</SelectItem>
                      <SelectItem value="TLS">TLS</SelectItem>
                      <SelectItem value="SCTP">SCTP</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Direction</Label>
                  <Select value={form.direction} onValueChange={(v) => setForm({ ...form, direction: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="inbound">Inbound</SelectItem>
                      <SelectItem value="outbound">Outbound</SelectItem>
                      <SelectItem value="both">Both</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Label>Description</Label>
                <Input value={form.portDescription} onChange={(e) => setForm({ ...form, portDescription: e.target.value })} placeholder="e.g., SIP signaling port" />
              </div>
            </div>
          )}

          {configType === "ims_config" && (
            <div className="space-y-3 border rounded-lg p-4">
              <h4 className="font-medium text-sm flex items-center gap-2"><Globe className="h-4 w-4" /> IMS Configuration</h4>
              <div>
                <Label>IMS Domain</Label>
                <Input value={form.imsDomain} onChange={(e) => setForm({ ...form, imsDomain: e.target.value })} placeholder="e.g., ims.oxio.com" />
              </div>
              <div>
                <Label>P-CSCF Address (Proxy)</Label>
                <Input value={form.pcscf} onChange={(e) => setForm({ ...form, pcscf: e.target.value })} placeholder="e.g., pcscf.ims.oxio.com" />
              </div>
              <div>
                <Label>I-CSCF Address (Interrogating)</Label>
                <Input value={form.icscf} onChange={(e) => setForm({ ...form, icscf: e.target.value })} placeholder="e.g., icscf.ims.oxio.com" />
              </div>
              <div>
                <Label>S-CSCF Address (Serving)</Label>
                <Input value={form.scscf} onChange={(e) => setForm({ ...form, scscf: e.target.value })} placeholder="e.g., scscf.ims.oxio.com" />
              </div>
            </div>
          )}

          {configType === "peering_sbc" && (
            <div className="space-y-3 border rounded-lg p-4">
              <h4 className="font-medium text-sm flex items-center gap-2"><Shield className="h-4 w-4" /> Peering / SBC Nodes</h4>
              <p className="text-xs text-muted-foreground">Standard internet peering uses 2 SBCs (NJ and CA), each with 2 redundant nodes (4 total).</p>
              {form.sbcNodes.map((node, idx) => (
                <div key={node.id} className="border rounded p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">{node.label}</span>
                    <Badge variant="outline">{node.location}</Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">IP Address</Label>
                      <Input
                        value={node.ip}
                        onChange={(e) => {
                          const nodes = [...form.sbcNodes];
                          nodes[idx] = { ...nodes[idx], ip: e.target.value };
                          setForm({ ...form, sbcNodes: nodes });
                        }}
                        placeholder="e.g., 203.0.113.1"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Port</Label>
                      <Input
                        value={node.port}
                        onChange={(e) => {
                          const nodes = [...form.sbcNodes];
                          nodes[idx] = { ...nodes[idx], port: e.target.value };
                          setForm({ ...form, sbcNodes: nodes });
                        }}
                        placeholder="5060"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div>
            <Label>Notes</Label>
            <Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Additional notes..." rows={2} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => { resetForm(); onOpenChange(false); }}>
            <X className="h-4 w-4 mr-1" />
            Cancel
          </Button>
          <Button
            onClick={() => {
              if (!form.name.trim()) {
                toast({ title: "Error", description: "Name is required", variant: "destructive" });
                return;
              }
              if (!form.brandId) {
                toast({ title: "Error", description: "Brand is required", variant: "destructive" });
                return;
              }
              onSubmit({
                name: form.name.trim(),
                brandId: form.brandId,
                configType,
                config: buildConfig(),
                status: "active",
                notes: form.notes.trim() || null,
              });
            }}
            disabled={isPending}
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            Add Configuration
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Developer Onboarding tab (Task #519)
//
// Per-brand launch-readiness overview combining API credential status per
// environment (status only — never secret values), integration test progress,
// and the wider onboarding checklist (org link, contract, payment, network).
// ---------------------------------------------------------------------------

type ReadinessLevel = "ready" | "in_progress" | "not_started";

interface DevOnboardingChecklistItem {
  key: string;
  label: string;
  done: boolean;
  detail: string;
  fix: "brands" | "wholesale-contracts" | "payment-methods" | "network-config" | "developers";
}

interface DevOnboardingRow {
  brandId: string;
  brandName: string;
  brandStatus: string | null;
  organization: string | null;
  credentials: Record<string, boolean>;
  configuredEnvCount: number;
  tests: {
    hasChecklist: boolean;
    total: number;
    passed: number;
    failed: number;
    notTested: number;
  };
  checklist: DevOnboardingChecklistItem[];
  missing: string[];
  readiness: ReadinessLevel;
}

const DEV_ONBOARDING_ENVS: Array<{ key: string; label: string }> = [
  { key: "dev", label: "Dev" },
  { key: "staging", label: "Staging" },
  { key: "sandbox", label: "Sandbox" },
  { key: "production", label: "Production" },
];

const READINESS_BADGE: Record<ReadinessLevel, { label: string; className: string }> = {
  ready: { label: "Ready", className: "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800" },
  in_progress: { label: "In progress", className: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800" },
  not_started: { label: "Not started", className: "bg-red-100 text-red-800 border-red-300 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800" },
};

const EMPTY_CRED_FORM = {
  clientId: "",
  clientSecret: "",
  apiKey: "",
  authToken: "",
};

// Inline "add credential" dialog so admins can close a credential gap for a
// brand/environment without leaving Brand Management. Mirrors the Developers
// page form (POST /api/admin/developer/api-keys). Write-only: secret values
// are never read back or displayed.
function AddCredentialDialog({
  target,
  onClose,
}: {
  target: { brandId: string; brandName: string; environment: string } | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [environment, setEnvironment] = useState(target?.environment ?? "dev");
  const [form, setForm] = useState(EMPTY_CRED_FORM);

  useEffect(() => {
    if (target) {
      setEnvironment(target.environment);
      setForm(EMPTY_CRED_FORM);
    }
  }, [target]);

  const createMutation = useMutation({
    mutationFn: (data: typeof form & { brandId: string; environment: string }) =>
      apiRequest("POST", "/api/admin/developer/api-keys", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brand-management/developer-onboarding"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/api-keys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/oxio-brand-id"] });
      toast({ title: "Credentials saved", description: "The environment now shows as configured." });
      onClose();
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to save credentials", variant: "destructive" });
    },
  });

  const handleSubmit = () => {
    if (!target) return;
    if (!form.clientId.trim() && !form.clientSecret.trim() && !form.apiKey.trim() && !form.authToken.trim()) {
      toast({ title: "Error", description: "Enter at least one credential value.", variant: "destructive" });
      return;
    }
    createMutation.mutate({ ...form, brandId: target.brandId, environment });
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto" data-testid="dialog-add-credential">
        <DialogHeader>
          <DialogTitle>Add API Credentials</DialogTitle>
          <DialogDescription>
            Configure Dot API credentials for <span className="font-medium text-foreground">{target?.brandName}</span>.
            Both OAuth (client_id/secret) and Basic Auth (api_key/auth_token) are supported. Values are stored encrypted and never displayed back.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Environment</Label>
            <Select value={environment} onValueChange={setEnvironment}>
              <SelectTrigger data-testid="select-cred-environment"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DEV_ONBOARDING_ENVS.map((env) => (
                  <SelectItem key={env.key} value={env.key}>{env.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Separator />
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">OAuth 2.0 Credentials</p>
          <div>
            <Label>Client ID</Label>
            <Input
              value={form.clientId}
              onChange={(e) => setForm((prev) => ({ ...prev, clientId: e.target.value }))}
              placeholder="e.g. oxio_client_abc123"
              data-testid="input-cred-client-id"
            />
          </div>
          <div>
            <Label>Client Secret</Label>
            <Input
              type="password"
              value={form.clientSecret}
              onChange={(e) => setForm((prev) => ({ ...prev, clientSecret: e.target.value }))}
              placeholder="e.g. oxio_secret_xyz789"
              data-testid="input-cred-client-secret"
            />
          </div>
          <Separator />
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Basic Auth Credentials (v2/v3 Quickstart)</p>
          <div>
            <Label>API Key</Label>
            <Input
              type="password"
              value={form.apiKey}
              onChange={(e) => setForm((prev) => ({ ...prev, apiKey: e.target.value }))}
              placeholder="API key (username)"
              data-testid="input-cred-api-key"
            />
          </div>
          <div>
            <Label>Auth Token</Label>
            <Input
              type="password"
              value={form.authToken}
              onChange={(e) => setForm((prev) => ({ ...prev, authToken: e.target.value }))}
              placeholder="Auth token (password)"
              data-testid="input-cred-auth-token"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} data-testid="button-cred-cancel">Cancel</Button>
          <Button onClick={handleSubmit} disabled={createMutation.isPending} data-testid="button-cred-save">
            {createMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            <Save className="h-4 w-4 mr-1" />
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeveloperOnboardingTab({
  onNavigateTab,
  isPartner,
}: {
  onNavigateTab: (tab: string) => void;
  isPartner: boolean;
}) {
  const { data: rows = [], isLoading, error } = useQuery<DevOnboardingRow[]>({
    queryKey: ["/api/admin/brand-management/developer-onboarding"],
  });
  const [credTarget, setCredTarget] = useState<{ brandId: string; brandName: string; environment: string } | null>(null);

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-purple-500" />
          <span className="ml-2 text-muted-foreground">Loading developer onboarding status...</span>
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-8 text-red-600">
          Failed to load developer onboarding status.
        </CardContent>
      </Card>
    );
  }

  const readyCount = rows.filter((r) => r.readiness === "ready").length;
  const inProgressCount = rows.filter((r) => r.readiness === "in_progress").length;
  const notStartedCount = rows.filter((r) => r.readiness === "not_started").length;

  const fixLink = (item: DevOnboardingChecklistItem) => {
    if (item.fix === "developers") {
      return (
        <Link href="/admin/developers">
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" data-testid={`link-fix-${item.key}`}>
            <ExternalLink className="h-3 w-3 mr-1" />
            Developers page
          </Button>
        </Link>
      );
    }
    if (item.fix === "network-config" && isPartner) return null;
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-6 px-2 text-xs"
        onClick={() => onNavigateTab(item.fix)}
        data-testid={`link-fix-${item.key}`}
      >
        <ExternalLink className="h-3 w-3 mr-1" />
        Go to tab
      </Button>
    );
  };

  return (
    <Card data-testid="card-developer-onboarding">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Code className="h-5 w-5 text-purple-500" />
              Developer Onboarding
            </CardTitle>
            <CardDescription className="mt-1">
              Per-brand API readiness and pre-launch checklist. Click a missing environment to add credentials in place, or manage
              everything on the <Link href="/admin/developers" className="underline underline-offset-2">Developers page</Link>. Stored
              secret values are never shown here.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <Badge variant="outline" className={READINESS_BADGE.ready.className} data-testid="badge-summary-ready">
              {readyCount} Ready
            </Badge>
            <Badge variant="outline" className={READINESS_BADGE.in_progress.className} data-testid="badge-summary-in-progress">
              {inProgressCount} In progress
            </Badge>
            <Badge variant="outline" className={READINESS_BADGE.not_started.className} data-testid="badge-summary-not-started">
              {notStartedCount} Not started
            </Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <div className="text-center py-10 text-muted-foreground">
            No brands yet. Create a brand on the Brands tab to start tracking developer onboarding.
          </div>
        ) : (
          <div className="space-y-4">
            {rows.map((row) => {
              const badge = READINESS_BADGE[row.readiness];
              const testPct = row.tests.total > 0 ? Math.round((row.tests.passed / row.tests.total) * 100) : 0;
              return (
                <div key={row.brandId} className="rounded-lg border p-4" data-testid={`row-dev-onboarding-${row.brandId}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2">
                      <Building className="h-4 w-4 text-purple-500" />
                      <span className="font-semibold text-foreground">{row.brandName}</span>
                      <span className="text-xs text-muted-foreground">
                        {row.organization ?? "No organization"}
                      </span>
                    </div>
                    <Badge variant="outline" className={badge.className} data-testid={`badge-readiness-${row.brandId}`}>
                      {badge.label}
                    </Badge>
                  </div>

                  <div className="grid gap-4 md:grid-cols-3">
                    <div>
                      <div className="flex items-center gap-1 text-xs font-medium text-muted-foreground mb-2">
                        <KeyRound className="h-3.5 w-3.5" />
                        API credentials
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {DEV_ONBOARDING_ENVS.map((env) => {
                          const configured = !!row.credentials[env.key];
                          if (configured) {
                            return (
                              <Badge
                                key={env.key}
                                variant="outline"
                                className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
                                data-testid={`badge-cred-${row.brandId}-${env.key}`}
                              >
                                <CheckCircle2 className="h-3 w-3 mr-1" />
                                {env.label}
                              </Badge>
                            );
                          }
                          return (
                            <button
                              key={env.key}
                              type="button"
                              onClick={() => setCredTarget({ brandId: row.brandId, brandName: row.brandName, environment: env.key })}
                              title={`Add ${env.label} credentials for ${row.brandName}`}
                              className="inline-flex items-center rounded-full border border-dashed bg-muted px-2.5 py-0.5 text-xs font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                              data-testid={`badge-cred-${row.brandId}-${env.key}`}
                            >
                              <Plus className="h-3 w-3 mr-1" />
                              {env.label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-xs text-muted-foreground mt-1.5">
                        {row.configuredEnvCount > 0
                          ? `Configured in ${row.configuredEnvCount} of ${DEV_ONBOARDING_ENVS.length} environments`
                          : "No credentials configured"}
                      </p>
                    </div>

                    <div>
                      <div className="flex items-center gap-1 text-xs font-medium text-muted-foreground mb-2">
                        <FlaskConical className="h-3.5 w-3.5" />
                        Integration tests
                      </div>
                      {row.tests.hasChecklist ? (
                        <div className="space-y-1.5">
                          <div className="h-2 rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full bg-emerald-500"
                              style={{ width: `${testPct}%` }}
                            />
                          </div>
                          <p className="text-xs text-muted-foreground" data-testid={`text-tests-${row.brandId}`}>
                            {row.tests.passed} passed · {row.tests.failed} failed · {row.tests.notTested} not tested (of {row.tests.total})
                          </p>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground" data-testid={`text-tests-${row.brandId}`}>
                          No test checklist yet — create one on the Developers page.
                        </p>
                      )}
                    </div>

                    <div>
                      <div className="flex items-center gap-1 text-xs font-medium text-muted-foreground mb-2">
                        <FileText className="h-3.5 w-3.5" />
                        Pre-launch checklist
                      </div>
                      <ul className="space-y-1">
                        {row.checklist.map((item) => (
                          <li key={item.key} className="flex items-center gap-1.5 text-xs" data-testid={`item-${row.brandId}-${item.key}`}>
                            {item.done ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-red-500 shrink-0" />
                            )}
                            <span className={item.done ? "text-foreground" : "text-muted-foreground"} title={item.detail}>
                              {item.label}
                            </span>
                            {!item.done && fixLink(item)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  {row.missing.length > 0 && (
                    <p className="text-xs text-muted-foreground mt-3" data-testid={`text-missing-${row.brandId}`}>
                      <span className="font-medium text-foreground">Missing to launch:</span> {row.missing.join(", ")}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
      <AddCredentialDialog target={credTarget} onClose={() => setCredTarget(null)} />
    </Card>
  );
}
