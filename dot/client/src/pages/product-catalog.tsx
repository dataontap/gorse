import { defaultTemplateFirst, isDefaultTemplate, DEFAULT_TEMPLATE_UID, GLOBAL_PAYG_ID, GLOBAL_PAYG_SECONDS } from "@shared/global-templates";
import { useState, useMemo, useEffect } from "react";
import { useQuery, useQueries, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AdminBackLink } from "@/components/AdminBackLink";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { 
  Package, 
  FileText, 
  Search, 
  Eye, 
  Edit, 
  Database, 
  Phone, 
  MessageSquare, 
  Globe, 
  Radio,
  Wifi,
  Shield,
  Home,
  ChevronRight,
  Clock,
  User,
  Hash,
  Copy,
  Plus,
  Signal,
  Settings,
  CreditCard,
  ArrowUpDown,
  X,
  Filter,
  SlidersHorizontal,
  Download,
  Rocket,
  UserCheck,
  Loader2,
} from "lucide-react";
import { Link, useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { useIsPartnerView } from "@/hooks/use-partner-view";
import type { Plan, Template, Brand, User as AuthUser } from "@shared/schema";
import { ProductDetailModal, resourceCatalog, type ProductSectionConfig } from "@/components/product-catalog/ProductDetailModal";
import { DURATION_OPTIONS } from "@/lib/constants";
import { DisclaimerDialog } from "@/components/ui/disclaimer-dialog";
import { canAuthorPlans } from "@/lib/plan-authoring";
import { ReadinessPanel, type ReadinessItem } from "@/components/ops/ReadinessPanel";

type CatalogReadinessPayload = {
  items?: ReadinessItem[];
  brandId?: string | null;
  environment?: string;
  runtimeEnvironment?: string | null;
};

// Format data amount with proper units
const formatDataAmount = (amount: string | number | null | undefined, unit: string | null | undefined): string => {
  if (!amount || amount === "0" || amount === 0) return "∞";
  const numAmount = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (isNaN(numAmount)) return "∞";
  const displayUnit = unit || "GB";
  // Convert to more readable format if large
  if (displayUnit === "GB" && numAmount >= 1000) {
    return `${(numAmount / 1000).toFixed(1)} TB`;
  }
  if (displayUnit === "MB" && numAmount >= 1024) {
    return `${(numAmount / 1024).toFixed(1)} GB`;
  }
  return `${numAmount} ${displayUnit}`;
};

// Get total data from dataBlocks array or fallback to generalDataAmount
const getTotalDataDisplay = (plan: any): string => {
  // Check if plan has dataBlocks array with valid entries
  const dataBlocks = plan.dataBlocks;
  if (dataBlocks && Array.isArray(dataBlocks) && dataBlocks.length > 0) {
    // Sum all data blocks or show first block if only one
    if (dataBlocks.length === 1) {
      const block = dataBlocks[0];
      return formatDataAmount(block.amount, block.unit);
    }
    // Multiple blocks - show total or first block with count
    const firstBlock = dataBlocks[0];
    if (firstBlock.amount) {
      return `${formatDataAmount(firstBlock.amount, firstBlock.unit)} +${dataBlocks.length - 1}`;
    }
  }
  // Fallback to generalDataAmount
  return formatDataAmount(plan.generalDataAmount, plan.generalDataUnit);
};

// Format voice minutes
const formatVoiceMinutes = (minutes: string | number | null | undefined, isUnlimited: boolean | null | undefined): string => {
  if (isUnlimited) return "Unlimited";
  if (!minutes || minutes === "0" || minutes === 0) return "∞";
  const numMinutes = typeof minutes === 'string' ? parseFloat(minutes) : minutes;
  if (isNaN(numMinutes)) return "∞";
  return `${numMinutes.toLocaleString()} min`;
};

// Format SMS count
const formatSmsCount = (count: string | number | null | undefined, isUnlimited: boolean | null | undefined): string => {
  if (isUnlimited) return "Unlimited";
  if (!count || count === "0" || count === 0) return "∞";
  const numCount = typeof count === 'string' ? parseFloat(count) : count;
  if (isNaN(numCount)) return "∞";
  return `${numCount.toLocaleString()} SMS`;
};

// Get validity/duration display
const getValidityText = (duration: string | null | undefined, recurrence: string | null | undefined): string => {
  const durationMap: Record<string, string> = {
    "CalendarMonth": "Monthly",
    "30Days": "30 Days",
    "7Days": "7 Days",
    "1Day": "Daily",
    "90Days": "90 Days",
    "365Days": "Annual",
    "Custom": "Custom"
  };
  const recurrenceMap: Record<string, string> = {
    "Subscription": "Recurring",
    "OneTime": "One-Time",
    "Recurring": "Recurring",
    "one-time": "One-Time",
    "recurring": "Recurring",
    "Topup": "Top-Up",
    "PAYG": "Pay-as-you-go"
  };
  const durationText = duration ? durationMap[duration] || duration : "Monthly";
  const recurrenceText = recurrence ? recurrenceMap[recurrence] || recurrence : "";
  return recurrenceText ? `${durationText} (${recurrenceText})` : durationText;
};

interface ProductSection {
  id: string;
  name: string;
  icon: React.ReactNode;
  description: string;
  fields: string[];
}

const productSections: ProductSection[] = [
  {
    id: "data",
    name: "Data Configuration",
    icon: <Database className="h-5 w-5" />,
    description: "Data allowances, hotspot, FUP policies",
    fields: ["generalDataAmount", "generalDataUnit", "enableHotspot", "enableDataSharing", "fupThreshold", "fupSpeed", "dataBlocks", "trafficLabels"]
  },
  {
    id: "voice",
    name: "Voice Services",
    icon: <Phone className="h-5 w-5" />,
    description: "Voice minutes, overage, voicemail, hunt groups",
    fields: ["voiceType", "voiceMinutes", "voiceOverageRate", "enableVoicemail", "enableHuntGroup", "enableAiVoiceAgent"]
  },
  {
    id: "sms",
    name: "SMS Configuration",
    icon: <MessageSquare className="h-5 w-5" />,
    description: "SMS allowances and overage rates",
    fields: ["smsType", "smsCount", "smsOverageRate", "markSmsUnlimited"]
  },
  {
    id: "roaming",
    name: "Roaming & IDD",
    icon: <Globe className="h-5 w-5" />,
    description: "International roaming, IDD zones, RLH",
    fields: ["roamingType", "roamingCountries", "enableIdd", "iddZones", "rlhEnabled"]
  },
  {
    id: "shortcodes",
    name: "Shortcodes",
    icon: <Radio className="h-5 w-5" />,
    description: "611, 411, 311, 988 configuration",
    fields: ["shortcode611", "shortcode411", "shortcode311", "shortcode988"]
  },
  {
    id: "network",
    name: "Network Services",
    icon: <Wifi className="h-5 w-5" />,
    description: "QCI priority, network slice, satellite",
    fields: ["qciPriority", "networkSlice", "apnConfig", "enableSatellite"]
  },
  {
    id: "wifi_calling",
    name: "WiFi Calling",
    icon: <Signal className="h-5 w-5" />,
    description: "WiFi calling and E911 address",
    fields: ["enableWifiCalling", "require911Address"]
  },
  {
    id: "device_management",
    name: "Device Management",
    icon: <Settings className="h-5 w-5" />,
    description: "IMEI blacklisting and notifications",
    fields: ["enableDeviceManagement", "deviceManagementSmsText", "deviceManagementWebhookUrl"]
  },
  {
    id: "sim_profile",
    name: "SIM Profile",
    icon: <CreditCard className="h-5 w-5" />,
    description: "Assigned SIM profile for provisioning",
    fields: ["simProfileId"]
  }
];

function formatDate(dateString: string | Date | null | undefined): string {
  if (!dateString) return "N/A";
  return new Date(dateString).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function getStatusColor(status: string | null | undefined): string {
  switch (status) {
    case "active": return "bg-green-100 text-green-700";
    case "pending": return "bg-amber-100 text-amber-700";
    case "draft": return "bg-yellow-100 text-yellow-700";
    case "template": return "bg-blue-100 text-blue-700";
    case "inactive": return "bg-muted text-foreground";
    default: return "bg-muted text-foreground";
  }
}

export default function ProductCatalog() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  // Partners browse the catalog to understand what's offered; authoring plans
  // stays with Dot staff, so the per-plan Edit action is hidden for them.
  const isPartner = useIsPartnerView();
  const { data: currentUser } = useQuery<Pick<AuthUser, "role">>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });
  const canCreatePlan = canAuthorPlans(currentUser?.role);
  const canManageCatalog = currentUser?.role === "admin" || currentUser?.role === "owner";
  const [showCreateDisclaimer, setShowCreateDisclaimer] = useState(false);
  const [downloadingFccPlanId, setDownloadingFccPlanId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState("plans");
  const [selectedSection, setSelectedSection] = useState<ProductSectionConfig | null>(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [filterEligibility, setFilterEligibility] = useState("");
  const [filterPlanClass, setFilterPlanClass] = useState("");
  const [filterRecurrence, setFilterRecurrence] = useState("");
  const [filterDuration, setFilterDuration] = useState("");
  const [filterCountry, setFilterCountry] = useState("");
  const [filterBrand, setFilterBrand] = useState("");
  // Task #230: serviceType filter so admins can split the catalog between
  // wireless and broadband (Home Internet) plans.
  const [filterServiceType, setFilterServiceType] = useState("");
  const [sortBy, setSortBy] = useState("name");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [publicationBrandId, setPublicationBrandId] = useState("");
  const [publicationEnvironment, setPublicationEnvironment] = useState<"staging" | "production">("staging");
  const [serverPublicationEnvironments, setServerPublicationEnvironments] = useState<Record<string, string>>({});

  const hasActiveFilters = filterEligibility || filterPlanClass || filterRecurrence || filterDuration || filterCountry || filterBrand || filterServiceType;

  const clearAllFilters = () => {
    setFilterEligibility("");
    setFilterPlanClass("");
    setFilterRecurrence("");
    setFilterDuration("");
    setFilterCountry("");
    setFilterBrand("");
    setFilterServiceType("");
  };

  const handleOpenSectionDetail = (section: ProductSection) => {
    const sectionConfig = resourceCatalog.find(s => s.id === section.id);
    if (sectionConfig) {
      setSelectedSection(sectionConfig);
      setDetailModalOpen(true);
    }
  };

  const { data: plansData, isLoading: plansLoading, error: plansError } = useQuery<any[]>({
    queryKey: ["/api/plans"],
    staleTime: 5000,
    gcTime: 10000,
    retry: 2,
    queryFn: async () => {
      const res = await fetch("/api/plans");
      if (res.status === 401) return []; // Not logged in, but don't treat as error for UI
      if (!res.ok) throw new Error("Failed to fetch plans");
      return res.json();
    }
  });
  const plans = plansData || [];

  const { data: myTemplatesData, isLoading: myTemplatesLoading, error: myTemplatesError } = useQuery<any[]>({
    queryKey: ["/api/templates"],
    staleTime: 5000,
    gcTime: 10000,
    retry: 2,
    queryFn: async () => {
      const res = await fetch("/api/templates");
      if (res.status === 401) return [];
      if (!res.ok) throw new Error("Failed to fetch templates");
      return res.json();
    }
  });
  const myTemplates = (myTemplatesData || []).filter((template) => !template.isGlobal);

  const { data: brandsData } = useQuery<Brand[]>({
    queryKey: ["/api/admin/brands"],
    staleTime: 30000,
    retry: false,
    queryFn: async () => {
      const res = await fetch("/api/admin/brands");
      if (!res.ok) return [];
      return res.json();
    },
  });
  const brands = brandsData || [];
  useEffect(() => {
    if (!publicationBrandId && brands[0]?.id) setPublicationBrandId(brands[0].id);
  }, [brands, publicationBrandId]);
  const brandsById = useMemo(() => {
    const map: Record<string, Brand> = {};
    for (const b of brands) map[b.id] = b;
    return map;
  }, [brands]);
  const getBrandLabel = (brandId: string | null | undefined): string => {
    if (!brandId) return "Global";
    return brandsById[brandId]?.name || "Unknown brand";
  };

  const catalogReadinessQuery = useQuery<CatalogReadinessPayload>({
    queryKey: ["/api/admin/catalog/readiness", publicationBrandId, publicationEnvironment, "publication"],
    queryFn: async () => {
      const params = new URLSearchParams({ environment: publicationEnvironment });
      if (publicationBrandId) params.set("brandId", publicationBrandId);
      const response = await fetch(`/api/admin/catalog/readiness?${params.toString()}`, { credentials: "include" });
      if (!response.ok) throw new Error("Catalog readiness is unavailable");
      return response.json();
    },
    enabled: canManageCatalog,
    retry: false,
  });
  const readinessItems = catalogReadinessQuery.data?.items ?? [];

  const { data: globalTemplatesData, isLoading: globalTemplatesLoading, error: globalTemplatesError } = useQuery<any[]>({
    queryKey: ["/api/templates/global"],
    staleTime: 5000,
    gcTime: 10000,
    retry: 2,
    queryFn: async () => {
      const res = await fetch("/api/templates/global");
      if (res.status === 401) return [];
      if (!res.ok) throw new Error("Failed to fetch global templates");
      return res.json();
    }
  });
  const globalTemplates = globalTemplatesData || [];

  const findTemplateReadiness = (template: any): ReadinessItem | undefined => {
    const templateId = String(template?.id ?? "");
    return readinessItems.find((item) => item.legacyTemplateId !== null
      && item.legacyTemplateId !== undefined
      && String(item.legacyTemplateId) === templateId);
  };

  const publishTemplateMutation = useMutation({
    mutationFn: async ({ template, publish }: { template: any; publish: boolean }) => {
      const response = await fetch(`/api/templates/${template.id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isGlobal: publish,
          ...(publish ? {
            readinessBrandId: publicationBrandId || undefined,
            readinessEnvironment: publicationEnvironment,
          } : {}),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const blockers = payload.readiness?.blockers
          ?.map((blocker: { message?: string }) => blocker.message)
          .filter(Boolean)
          .join("; ");
        throw new Error(blockers || payload.error || "Template publication could not be saved");
      }
      return { payload, template, publish };
    },
    onSuccess: ({ payload, template, publish }) => {
      const runtimeEnvironment = payload?.readiness?.environment;
      if (runtimeEnvironment) {
        setServerPublicationEnvironments((current) => ({ ...current, [String(template.id)]: runtimeEnvironment }));
      }
      queryClient.invalidateQueries({ queryKey: ["/api/templates"] });
      queryClient.invalidateQueries({ queryKey: ["/api/templates/global"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/readiness"] });
      toast({
        title: publish ? "Template published" : "Template unpublished",
        description: publish
          ? `Publication was admitted by the server for ${runtimeEnvironment ?? "the selected environment"}.`
          : "The template is no longer available as a global commercial template.",
      });
    },
    onError: (error: Error) => toast({
      title: "Publication blocked",
      description: error.message,
      variant: "destructive",
    }),
  });

  const isLoading = plansLoading || myTemplatesLoading || globalTemplatesLoading;
  const hasError = !!(plansError || myTemplatesError || globalTemplatesError);
  
  // Debug logging
  console.log("Product Catalog Data:", { 
    plans: plans.length, 
    myTemplates: myTemplates.length, 
    globalTemplates: globalTemplates.length,
    isLoading,
    hasError,
    errors: { plansError, myTemplatesError, globalTemplatesError }
  });

  const combinedPlans = useMemo(() => {
    // Start with actual plans
    const allPlans = plans ? [...plans] : [];
    
    // Add templates as "virtual" plans if they don't already exist as a plan
    // A template is considered a plan if its templateUid could be a planIdentifier
    if (myTemplates && Array.isArray(myTemplates)) {
      myTemplates.forEach(template => {
        if (!template) return;
        const uid = template.templateUid || `TMPL-${template.id}`;
        const exists = allPlans.some(p => p.planIdentifier === uid || p.id === uid);
        if (!exists) {
          // Cast template to Plan-like object
          const virtualPlan = {
            ...(typeof template.planData === 'object' && template.planData !== null ? (template.planData as Record<string, any>) : {}),
            id: uid,
            planIdentifier: uid,
            name: template.name,
            description: template.description,
            status: "template", // Special status to indicate it's a template acting as a plan
            createdAt: template.createdAt,
            updatedAt: template.updatedAt,
            isTemplate: true,
            templateId: template.id // Include the numeric ID for Matrixx lookups
          } as any;
          allPlans.push(virtualPlan);
        }
      });
    }

    if (globalTemplates && Array.isArray(globalTemplates)) {
      globalTemplates.forEach(template => {
        if (!template) return;
        const uid = template.templateUid || `TMPL-${template.id}`;
        const exists = allPlans.some(p => p.planIdentifier === uid || p.id === uid);
        if (!exists) {
          const virtualPlan = {
            ...(typeof template.planData === 'object' && template.planData !== null ? (template.planData as Record<string, any>) : {}),
            id: uid,
            planIdentifier: uid,
            name: template.name,
            description: template.description,
            status: "template",
            createdAt: template.createdAt,
            updatedAt: template.updatedAt,
            isTemplate: true,
            isGlobal: true,
            templateId: template.id
          } as any;
          allPlans.push(virtualPlan);
        }
      });
    }

    return allPlans;
  }, [plans, myTemplates, globalTemplates]);

  const matchesRecurrence = (recurrence: any, supportedRecurrence: any, filter: string) => {
    if (!filter) return true;
    const recurrenceMap: Record<string, string[]> = {
      "Subscription": ["Subscription", "Recurring", "recurring"],
      "Topup": ["Topup", "OneTime", "one-time"],
      "PAYG": ["PAYG", "PayAsYouGo"],
    };
    const matchValues = recurrenceMap[filter] || [filter];
    if (recurrence && matchValues.some(v => v.toLowerCase() === String(recurrence).toLowerCase())) return true;
    if (Array.isArray(supportedRecurrence)) {
      return supportedRecurrence.some((sr: string) => matchValues.some(v => v.toLowerCase() === sr.toLowerCase()));
    }
    return false;
  };

  const matchesCountry = (country: any, filter: string) => {
    if (!filter) return true;
    if (Array.isArray(country)) {
      return country.some((c: string) => c === filter);
    }
    return country === filter;
  };

  const matchesBrand = (brandId: any, filter: string) => {
    if (!filter) return true;
    if (filter === "__none__") return !brandId;
    return brandId === filter;
  };

  const applyFilters = (plan: any) => {
    if (filterEligibility && plan.eligibility !== filterEligibility) return false;
    if (filterPlanClass && plan.planClass !== filterPlanClass) return false;
    if (filterRecurrence && !matchesRecurrence(plan.recurrence, plan.supportedRecurrence, filterRecurrence)) return false;
    if (filterDuration && plan.duration !== filterDuration) return false;
    if (filterCountry && !matchesCountry(plan.country, filterCountry)) return false;
    if (filterBrand && !matchesBrand(plan.brandId, filterBrand)) return false;
    if (filterServiceType && (plan.serviceType ?? "wireless") !== filterServiceType) return false;
    return true;
  };

  const applyTemplateFilters = (template: any) => {
    const pd = template?.planData;
    if (filterEligibility && pd?.eligibility !== filterEligibility) return false;
    if (filterPlanClass && pd?.planClass !== filterPlanClass) return false;
    if (filterRecurrence && !matchesRecurrence(pd?.recurrence, pd?.supportedRecurrence, filterRecurrence)) return false;
    if (filterDuration && pd?.duration !== filterDuration) return false;
    if (filterCountry && !matchesCountry(pd?.country, filterCountry)) return false;
    if (filterBrand && !matchesBrand(pd?.brandId, filterBrand)) return false;
    if (filterServiceType && (pd?.serviceType ?? "wireless") !== filterServiceType) return false;
    return true;
  };

  const applySorting = (items: any[]) => {
    return [...items].sort((a, b) => {
      let cmp = 0;
      if (sortBy === "name") {
        cmp = (a.name || "").localeCompare(b.name || "");
      } else if (sortBy === "date") {
        cmp = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
      } else if (sortBy === "price") {
        cmp = (parseFloat(a.price) || 0) - (parseFloat(b.price) || 0);
      }
      return sortDirection === "asc" ? cmp : -cmp;
    });
  };

  const applyTemplateSorting = (items: any[]) => {
    return [...items].sort((a, b) => {
      let cmp = 0;
      const aData = a.planData || {};
      const bData = b.planData || {};
      if (sortBy === "name") {
        cmp = (a.name || "").localeCompare(b.name || "");
      } else if (sortBy === "date") {
        cmp = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
      } else if (sortBy === "price") {
        cmp = (parseFloat(aData.price) || 0) - (parseFloat(bData.price) || 0);
      }
      return sortDirection === "asc" ? cmp : -cmp;
    });
  };

  const filteredPlans = useMemo(() => {
    const searched = (combinedPlans || []).filter(plan =>
      plan?.name?.toLowerCase().includes((searchQuery || "").toLowerCase()) ||
      plan?.planIdentifier?.toLowerCase().includes((searchQuery || "").toLowerCase()) ||
      plan?.description?.toLowerCase().includes((searchQuery || "").toLowerCase())
    );
    const filtered = searched.filter(applyFilters);
    return applySorting(filtered);
  }, [combinedPlans, searchQuery, filterEligibility, filterPlanClass, filterRecurrence, filterDuration, filterCountry, filterBrand, filterServiceType, sortBy, sortDirection]);

  const filteredMyTemplates = useMemo(() => {
    const searched = (myTemplates || []).filter(template =>
      template?.name?.toLowerCase().includes((searchQuery || "").toLowerCase()) ||
      template?.description?.toLowerCase().includes((searchQuery || "").toLowerCase())
    );
    const filtered = searched.filter(applyTemplateFilters);
    return applyTemplateSorting(filtered);
  }, [myTemplates, searchQuery, filterEligibility, filterPlanClass, filterRecurrence, filterDuration, filterCountry, filterBrand, filterServiceType, sortBy, sortDirection]);

  const filteredGlobalTemplates = useMemo(() => {
    const searched = (globalTemplates || []).filter(template =>
      template?.name?.toLowerCase().includes((searchQuery || "").toLowerCase()) ||
      template?.description?.toLowerCase().includes((searchQuery || "").toLowerCase())
    );
    const filtered = searched.filter(applyTemplateFilters);
    return defaultTemplateFirst(applyTemplateSorting(filtered));
  }, [globalTemplates, searchQuery, filterEligibility, filterPlanClass, filterRecurrence, filterDuration, filterCountry, filterBrand, filterServiceType, sortBy, sortDirection]);

  const handleViewPlan = (plan: any) => {
    if (plan.isTemplate) {
      setLocation(`/create-plan?templateId=${plan.templateId || plan.id}&mode=view`);
    } else {
      setLocation(`/create-plan?id=${plan.id}&mode=view`);
    }
  };

  const handleEditPlan = (plan: any) => {
    if (plan.isTemplate) {
      setLocation(`/create-plan?templateId=${plan.templateId || plan.id}&mode=edit`);
    } else {
      setLocation(`/create-plan?id=${plan.id}&mode=edit`);
    }
  };

  const handleUseTemplate = (template: Template) => {
    setLocation(`/create-plan?templateId=${template.id}&mode=edit`);
  };

  const renderTemplatePublicationControls = (template: any) => {
    if (!canManageCatalog) return null;
    const readiness = findTemplateReadiness(template);
    const readinessObject = typeof readiness?.readiness === "object" && readiness.readiness
      ? readiness.readiness : undefined;
    const publicationReadiness = readiness?.publicationReadiness;
    const blockers = publicationReadiness?.blockers ?? readinessObject?.blockers ?? readiness?.blockers ?? [];
    const runtimeEnvironment = serverPublicationEnvironments[String(template.id)]
      ?? catalogReadinessQuery.data?.runtimeEnvironment
      ?? readiness?.runtimeEnvironment
      ?? template.runtimeEnvironment
      ?? template.serverRuntimeEnvironment
      ?? template.publicationEnvironment
      ?? template.readiness?.environment;
    const published = template.isGlobal === true;
    const canPublish = published || publicationReadiness?.orderable === true;
    return (
      <div className="space-y-2 border-t pt-3" data-testid={`template-publication-${template.id}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Badge variant={published ? "default" : "outline"}>{published ? "Published" : "Draft"}</Badge>
            <span className="text-xs text-muted-foreground">
              Runtime: {runtimeEnvironment ?? "Not reported by server"}
            </span>
          </div>
          <Button
            size="sm"
            variant={published ? "outline" : "default"}
            disabled={!canPublish || publishTemplateMutation.isPending}
            onClick={() => publishTemplateMutation.mutate({ template, publish: !published })}
          >
            {published ? "Unpublish" : "Publish"}
          </Button>
        </div>
        {!published && (
          <div className="text-xs text-muted-foreground">
            {catalogReadinessQuery.isLoading ? "Checking server readiness…" : !readiness
              ? "Server readiness for this commercial revision is unavailable."
              : blockers.length
                ? <span className="text-destructive">Blocked: {blockers.map((blocker: { message?: string; title?: string } | string) => typeof blocker === "string" ? blocker : blocker.message ?? blocker.title ?? "Unresolved blocker").join("; ")}</span>
                : publicationReadiness?.orderable === true ? "All publication readiness checks passed." : "Awaiting publication readiness confirmation."}
          </div>
        )}
        {published && <p className="text-xs text-muted-foreground">Publication state is server-controlled; unpublish before changing the commercial definition.</p>}
      </div>
    );
  };

  const handleContinueToCreatePlan = () => {
    setShowCreateDisclaimer(false);
    setLocation("/create-plan");
  };

  // Task #400 — staff workflow for subscriber-customized plan versions: activate
  // a PENDING version, then assign the activated version back to the originating
  // subscriber's subscription.
  const activatePlanMutation = useMutation({
    mutationFn: async (planId: string) => {
      const res = await apiRequest("POST", `/api/admin/plans/${planId}/activate`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/plans"] });
      toast({ title: "Plan activated", description: "The pending version is now active." });
    },
    onError: (error: any) => {
      toast({ title: "Activation failed", description: error?.message || "Could not activate plan", variant: "destructive" });
    },
  });

  const assignPlanMutation = useMutation({
    mutationFn: async (planId: string) => {
      const res = await apiRequest("POST", `/api/admin/plans/${planId}/assign`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/plans"] });
      toast({ title: "Plan assigned", description: "The subscriber's subscription was updated." });
    },
    onError: (error: any) => {
      toast({ title: "Assignment failed", description: error?.message || "Could not assign plan", variant: "destructive" });
    },
  });

  const handleDownloadFccLabel = async (plan: any) => {
    setDownloadingFccPlanId(plan.id);
    try {
      // Saved plans are sourced from their stored record (GET by id). Templates
      // acting as virtual plans aren't in the plans table, so post their data.
      const response = plan.isTemplate
        ? await fetch("/api/generate-fcc-label", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(plan),
          })
        : await fetch(`/api/plans/${plan.id}/fcc-label`);

      if (!response.ok) {
        throw new Error("Failed to generate FCC label");
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `FCC-Broadband-Facts-${plan.name || "Plan"}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);

      toast({
        title: "FCC Label Downloaded",
        description: "Broadband Facts label has been downloaded successfully.",
      });
    } catch (error) {
      console.error("Error downloading FCC label:", error);
      toast({
        title: "Error",
        description: "Failed to download FCC Broadband Facts label.",
        variant: "destructive",
      });
    } finally {
      setDownloadingFccPlanId(null);
    }
  };

  const matrixxConfigs = useQueries({
    queries: (filteredPlans || []).map(plan => {
      const id = plan?.templateId || (plan?.isTemplate ? plan?.id : null);
      return {
        queryKey: ["/api/admin/matrixx-configs/template", id],
        enabled: !!id && id !== null,
        staleTime: 30000,
        queryFn: async () => {
          try {
            if (!id) return [];
            const res = await fetch(`/api/admin/matrixx-configs/template/${id}`);
            if (!res.ok) return [];
            return await res.json();
          } catch (e) {
            console.error("Error fetching Matrixx config", e);
            return [];
          }
        }
      };
    })
  });

  const getMatrixxStatus = (plan: any, index: number) => {
    try {
      if (!matrixxConfigs || !matrixxConfigs[index]) return null;
      const configs = matrixxConfigs[index]?.data;
      if (!configs || !Array.isArray(configs) || configs.length === 0) return null;
      return configs[0]?.status;
    } catch (e) {
      return null;
    }
  };

  const renderPlanCard = (plan: any, index: number) => (
    <div key={plan.id} className="px-0 sm:px-0 h-full">
      <Card className="hover:shadow-lg transition-all cursor-pointer group flex flex-col h-full bg-background/90 backdrop-blur-sm mx-0 overflow-hidden border w-full min-w-0">
        <CardHeader className="pb-3 px-4 sm:px-6">
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1 min-w-0">
              <CardTitle className="text-base sm:text-lg truncate font-bold text-foreground">{plan.name}</CardTitle>
              <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                <Badge variant="outline" className="font-mono text-[10px] sm:text-xs bg-muted/50">
                  <Hash className="h-3 w-3 mr-1" />
                  {plan.planIdentifier || plan.id.slice(0, 8)}
                </Badge>
                {plan.version && plan.version > 1 && (
                  <Badge variant="secondary" className="text-[10px] sm:text-xs">
                    v{plan.version}
                  </Badge>
                )}
                {getMatrixxStatus(plan, index) && (
                  <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200 text-[10px] h-5">
                    Matrixx: {getMatrixxStatus(plan, index)}
                  </Badge>
                )}
                {plan.brandId ? (
                  <Badge
                    variant="outline"
                    className="text-[10px] sm:text-xs bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900"
                    data-testid={`badge-plan-brand-${plan.id}`}
                    title={`Owning brand: ${getBrandLabel(plan.brandId)}`}
                  >
                    <Shield className="h-3 w-3 mr-1" />
                    {getBrandLabel(plan.brandId)}
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="text-[10px] sm:text-xs bg-muted/50 text-muted-foreground"
                    data-testid={`badge-plan-brand-${plan.id}`}
                    title="No owning brand (visible to all brands)"
                  >
                    <Globe className="h-3 w-3 mr-1" />
                    Global
                  </Badge>
                )}
              </div>
            </div>
            <Badge className={`${getStatusColor(plan.status)} shrink-0 text-[10px] sm:text-xs`}>
              {plan.status || "draft"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 flex-1 flex flex-col px-4 sm:px-6 pb-4">
          <CardDescription className="line-clamp-2 text-sm text-muted-foreground">
            {plan.description || "No description provided"}
          </CardDescription>

          <div className="bg-gradient-to-br from-muted to-blue-50/30 dark:to-blue-950/30 rounded-lg p-3 sm:p-4 space-y-2.5 border border-border">
            <div className="text-[10px] sm:text-xs font-bold text-muted-foreground uppercase tracking-widest mb-1">Entitlements</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-3 text-[10px] sm:text-xs">
              <div className="flex flex-row sm:flex-col items-center justify-between sm:justify-center p-2 bg-background rounded-md border border-border shadow-sm gap-2">
                <div className="flex items-center gap-2 sm:flex-col sm:gap-1">
                  <Database className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-blue-500" />
                  <span className="text-muted-foreground text-[9px] uppercase sm:hidden">Data</span>
                </div>
                <div className="flex flex-col items-end sm:items-center min-w-0">
                  <span className="font-bold text-foreground truncate w-full text-right sm:text-center">{getTotalDataDisplay(plan)}</span>
                  <span className="text-muted-foreground text-[9px] uppercase hidden sm:inline">Data</span>
                </div>
              </div>
              <div className="flex flex-row sm:flex-col items-center justify-between sm:justify-center p-2 bg-background rounded-md border border-border shadow-sm gap-2">
                <div className="flex items-center gap-2 sm:flex-col sm:gap-1">
                  <Phone className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-green-500" />
                  <span className="text-muted-foreground text-[9px] uppercase sm:hidden">Voice</span>
                </div>
                <div className="flex flex-col items-end sm:items-center min-w-0">
                  <span className="font-bold text-foreground truncate w-full text-right sm:text-center">{formatVoiceMinutes(plan.voiceMinutes, plan.markVoiceUnlimited)}</span>
                  <span className="text-muted-foreground text-[9px] uppercase hidden sm:inline">Voice</span>
                </div>
              </div>
              <div className="flex flex-row sm:flex-col items-center justify-between sm:justify-center p-2 bg-background rounded-md border border-border shadow-sm gap-2">
                <div className="flex items-center gap-2 sm:flex-col sm:gap-1">
                  <MessageSquare className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-purple-500" />
                  <span className="text-muted-foreground text-[9px] uppercase sm:hidden">SMS</span>
                </div>
                <div className="flex flex-col items-end sm:items-center min-w-0">
                  <span className="font-bold text-foreground truncate w-full text-right sm:text-center">{formatSmsCount(plan.smsCount, plan.markSmsUnlimited)}</span>
                  <span className="text-muted-foreground text-[9px] uppercase hidden sm:inline">SMS</span>
                </div>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between text-[10px] sm:text-xs pt-2.5 border-t border-border/60 gap-1.5 sm:gap-0">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="font-medium">Validity:</span>
                <span className="truncate">{(plan.id === DEFAULT_TEMPLATE_UID || plan.id === GLOBAL_PAYG_ID) && plan.customDuration === GLOBAL_PAYG_SECONDS
                  ? '10 years · Pay as you go' : getValidityText(plan.duration, plan.recurrence)}</span>
              </div>
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Globe className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="truncate">{Array.isArray(plan.country) ? plan.country.join(", ") : (plan.country || "N/A")}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <div className="flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" />
              {formatDate(plan.createdAt).split(",")[0]}
            </div>
            <div className="flex items-center gap-1">
              <User className="h-3.5 w-3.5" />
              {plan.eligibility || "N/A"}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between pt-4 border-t border-border gap-3 mt-auto">
            <div className="flex flex-col">
              <span className="text-lg sm:text-xl font-black text-primary leading-none">
                ${plan.price}
              </span>
              <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-tight">{plan.currency}</span>
            </div>
            <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-9 px-3 border-border hover:bg-muted text-foreground font-medium"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDownloadFccLabel(plan);
                }}
                disabled={downloadingFccPlanId === plan.id}
                title="Download FCC Broadband Facts label"
                data-testid={`button-download-fcc-${plan.id}`}
              >
                <Download className="h-4 w-4 text-muted-foreground" />
                <span className="hidden lg:inline ml-1.5">{downloadingFccPlanId === plan.id ? "..." : "FCC Label"}</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-9 px-3 sm:px-4 border-border hover:bg-muted text-foreground font-medium"
                onClick={(e) => {
                  e.stopPropagation();
                  handleViewPlan(plan);
                }}
              >
                <Eye className="h-4 w-4 mr-1.5 text-muted-foreground" />
                <span>View</span>
              </Button>
              {!isPartner && plan.status === "pending" && plan.parentPlanId && plan.userId && (
                <Button
                  size="sm"
                  className="h-9 px-3 sm:px-4 font-bold shadow-sm bg-amber-600 hover:bg-amber-700 text-white"
                  onClick={(e) => {
                    e.stopPropagation();
                    activatePlanMutation.mutate(plan.id);
                  }}
                  disabled={activatePlanMutation.isPending}
                  data-testid={`button-activate-${plan.id}`}
                >
                  {activatePlanMutation.isPending && activatePlanMutation.variables === plan.id ? (
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                  ) : (
                    <Rocket className="h-4 w-4 mr-1.5" />
                  )}
                  <span>Activate</span>
                </Button>
              )}
              {!isPartner && plan.status === "active" && plan.parentPlanId && plan.userId && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9 px-3 sm:px-4 font-bold shadow-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    assignPlanMutation.mutate(plan.id);
                  }}
                  disabled={assignPlanMutation.isPending}
                  data-testid={`button-assign-${plan.id}`}
                >
                  {assignPlanMutation.isPending && assignPlanMutation.variables === plan.id ? (
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                  ) : (
                    <UserCheck className="h-4 w-4 mr-1.5" />
                  )}
                  <span>Assign</span>
                </Button>
              )}
              {!isPartner && (
                <Button
                  size="sm"
                  className="h-9 px-3 sm:px-4 font-bold shadow-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleEditPlan(plan);
                  }}
                >
                  <Edit className="h-4 w-4 mr-1.5" />
                  <span>Edit</span>
                </Button>
              )}
            </div>
          </div>

          {plan.parentPlanId && (
            <div className="text-[10px] text-muted-foreground flex items-center gap-1 mt-2">
              <ChevronRight className="h-3 w-3" />
              Forked from: {plan.parentPlanId.slice(0, 8)}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );

  const getProductSectionStats = (section: ProductSection) => {
    let configured = 0;
    plans.forEach(plan => {
      const hasConfig = section.fields.some(field => {
        const value = (plan as any)[field];
        return value !== null && value !== undefined && value !== "" && value !== false && 
               (Array.isArray(value) ? value.length > 0 : true);
      });
      if (hasConfig) configured++;
    });
    return configured;
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-purple-50 dark:from-blue-950 dark:to-purple-950">
      <div className="mx-auto w-full max-w-screen-2xl px-4 py-4 sm:px-6 sm:py-8 lg:px-8">
        <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 mb-6 sm:mb-8">
          <div className="flex items-center gap-3 w-full sm:w-auto">
            <div className="p-2 sm:p-3 bg-gradient-to-br from-blue-500 to-purple-500 rounded-lg shrink-0">
              <Package className="h-5 w-5 sm:h-6 sm:w-6 text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-xl sm:text-3xl font-bold text-foreground truncate">Product Catalog</h1>
              <p className="text-xs sm:text-sm text-muted-foreground truncate">
                Manage products and versions
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="flex-1 sm:flex-none">
              <AdminBackLink variant="outline" />
            </div>
            <Link href="/home" className="flex-1 sm:flex-none">
              <Button variant="outline" size="sm" className="w-full h-9">
                <Home className="h-4 w-4 mr-2" />
                Home
              </Button>
            </Link>
          </div>
        </div>
        {canCreatePlan && <div className="mb-6">
          <ReadinessPanel />
        </div>}
        {canManageCatalog && <Card className="mb-6 shadow-sm mx-0" data-testid="card-template-publication-scope">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Commercial publication scope</CardTitle>
            <CardDescription>Choose the brand and environment sent to the server readiness gate. The returned runtime environment is server-derived.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-muted-foreground">
              Brand
              <select aria-label="Publication brand" className="mt-1 block h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground" value={publicationBrandId} onChange={(event) => setPublicationBrandId(event.target.value)}>
                <option value="">Global canonical definition</option>
                {brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name || brand.id}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-muted-foreground">
              Environment
              <select aria-label="Publication environment" className="mt-1 block h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground" value={publicationEnvironment} onChange={(event) => setPublicationEnvironment(event.target.value as "staging" | "production")}>
                <option value="staging">Staging</option>
                <option value="production">Production</option>
              </select>
            </label>
          </CardContent>
        </Card>}

        {!isLoading && !plansData && !myTemplatesData && !globalTemplatesData && hasError && (
          <Card className="border-red-200 bg-red-50 mb-6 mx-0">
            <CardContent className="py-4">
              <p className="text-red-600 font-medium">Unable to load data. Please make sure you're logged in.</p>
            </CardContent>
          </Card>
        )}

        <Card className="mb-6 shadow-sm mx-0">
          <CardContent className="py-4 px-4 sm:px-6 space-y-4">
            <div className="flex flex-wrap items-center gap-4 sm:gap-6">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">Eligibility</span>
                <div className="flex flex-wrap gap-1.5">
                  {["Individual", "Shared", "Pooled"].map((val) => (
                    <span
                      key={val}
                      onClick={() => setFilterEligibility(filterEligibility === val ? "" : val)}
                      className={`cursor-pointer inline-flex items-center rounded-full px-2.5 py-1 text-[10px] sm:text-xs font-medium transition-all border ${
                        filterEligibility === val
                          ? "bg-primary text-primary-foreground shadow-sm border-primary"
                          : "bg-muted text-muted-foreground hover:border border-transparent"
                      }`}
                    >
                      {val}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">Class</span>
                <div className="flex flex-wrap gap-1.5">
                  {["Base", "Booster", "Add-on"].map((val) => (
                    <span
                      key={val}
                      onClick={() => setFilterPlanClass(filterPlanClass === val ? "" : val)}
                      className={`cursor-pointer inline-flex items-center rounded-full px-2.5 py-1 text-[10px] sm:text-xs font-medium transition-all border ${
                        filterPlanClass === val
                          ? "bg-primary text-primary-foreground shadow-sm border-primary"
                          : "bg-muted text-muted-foreground hover:border border-transparent"
                      }`}
                    >
                      {val}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">Recurrence</span>
                <div className="flex flex-wrap gap-1.5">
                  {["Subscription", "Topup", "PAYG"].map((val) => (
                    <span
                      key={val}
                      onClick={() => setFilterRecurrence(filterRecurrence === val ? "" : val)}
                      className={`cursor-pointer inline-flex items-center rounded-full px-2.5 py-1 text-[10px] sm:text-xs font-medium transition-all border ${
                        filterRecurrence === val
                          ? "bg-primary text-primary-foreground shadow-sm border-primary"
                          : "bg-muted text-muted-foreground hover:border border-transparent"
                      }`}
                    >
                      {val}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Select value={filterDuration || "all"} onValueChange={(v) => setFilterDuration(v === "all" ? "" : v)}>
                <SelectTrigger className="w-full sm:w-[160px] bg-muted/50 border-border h-9">
                  <SelectValue placeholder="All Durations" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Durations</SelectItem>
                  {DURATION_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={filterCountry || "all"} onValueChange={(v) => setFilterCountry(v === "all" ? "" : v)}>
                <SelectTrigger className="w-full sm:w-[160px] bg-muted/50 border-border h-9">
                  <SelectValue placeholder="All Countries" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Countries</SelectItem>
                  <SelectItem value="United States">United States</SelectItem>
                  <SelectItem value="Canada">Canada</SelectItem>
                  <SelectItem value="Mexico">Mexico</SelectItem>
                </SelectContent>
              </Select>
              <Select
                value={filterServiceType || "all"}
                onValueChange={(v) => setFilterServiceType(v === "all" ? "" : v)}
              >
                <SelectTrigger
                  className="w-full sm:w-[160px] bg-muted/50 border-border h-9"
                  data-testid="select-filter-service-type"
                >
                  <SelectValue placeholder="All Services" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Services</SelectItem>
                  <SelectItem value="wireless" data-testid="option-filter-service-wireless">Wireless</SelectItem>
                  <SelectItem value="broadband" data-testid="option-filter-service-broadband">Home Internet</SelectItem>
                </SelectContent>
              </Select>
              <Select value={filterBrand || "all"} onValueChange={(v) => setFilterBrand(v === "all" ? "" : v)}>
                <SelectTrigger
                  className="w-full sm:w-[180px] bg-muted/50 border-border h-9"
                  data-testid="select-filter-brand"
                >
                  <SelectValue placeholder="All Brands" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Brands</SelectItem>
                  <SelectItem value="__none__">Global (no brand)</SelectItem>
                  {brands.map((b) => (
                    <SelectItem key={b.id} value={b.id} data-testid={`option-filter-brand-${b.id}`}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={sortBy} onValueChange={setSortBy}>
                <SelectTrigger className="w-full sm:w-[150px] bg-muted/50 border-border h-9">
                  <SelectValue placeholder="Sort By" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="name">Name</SelectItem>
                  <SelectItem value="date">Date Created</SelectItem>
                  <SelectItem value="price">Price</SelectItem>
                </SelectContent>
              </Select>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1 sm:flex-none border-border h-9"
                  onClick={() => setSortDirection(sortDirection === "asc" ? "desc" : "asc")}
                >
                  <ArrowUpDown className={`h-4 w-4 transition-transform ${sortDirection === "desc" ? "rotate-180" : ""}`} />
                  <span className="ml-1 text-xs">{sortDirection === "asc" ? "Asc" : "Desc"}</span>
                </Button>
                {hasActiveFilters && (
                  <Button variant="ghost" size="sm" className="flex-1 sm:flex-none text-red-500 hover:text-red-600 hover:bg-red-50 h-9" onClick={clearAllFilters}>
                    <X className="h-4 w-4 mr-1" />
                    Clear
                  </Button>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6 min-w-0">
          <div className="overflow-x-auto pb-2 -mx-4 px-4 sm:mx-0 sm:px-0 scrollbar-hide">
            <TabsList className="inline-flex w-max sm:grid sm:w-full sm:grid-cols-4 min-w-max sm:min-w-0 bg-background/80 backdrop-blur-sm p-1 shadow-sm">
              <TabsTrigger value="plans" className="flex items-center gap-2 whitespace-nowrap py-2 px-3 sm:px-4 text-xs sm:text-sm">
                <FileText className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>Plans</span> <Badge variant="secondary" className="ml-1 px-1 py-0 text-[9px] sm:text-[10px]">{hasActiveFilters ? filteredPlans.length : combinedPlans.length}</Badge>
              </TabsTrigger>
              <TabsTrigger value="my-templates" className="flex items-center gap-2 whitespace-nowrap py-2 px-3 sm:px-4 text-xs sm:text-sm">
                <Plus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>Templates</span>
                <Badge variant="secondary" className="ml-1 px-1 py-0 text-[9px] sm:text-[10px]">{myTemplates.length}</Badge>
              </TabsTrigger>
              <TabsTrigger value="global-templates" className="flex items-center gap-2 whitespace-nowrap py-2 px-3 sm:px-4 text-xs sm:text-sm">
                <Globe className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>Global</span>
                <Badge variant="secondary" className="ml-1 px-1 py-0 text-[9px] sm:text-[10px]">{globalTemplates.length}</Badge>
              </TabsTrigger>
              <TabsTrigger value="products" className="flex items-center gap-2 whitespace-nowrap py-2 px-3 sm:px-4 text-xs sm:text-sm">
                <Package className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                Products
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="plans" className="space-y-6 mx-0 min-w-0">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-4">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search plans by name, ID, or description..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10 h-10 sm:h-11"
                />
              </div>
              {canCreatePlan && (
                <Button
                  className="w-full sm:w-auto h-10 sm:h-11 px-6"
                  onClick={() => setShowCreateDisclaimer(true)}
                  data-testid="button-catalog-create-plan"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Create New Plan
                </Button>
              )}
            </div>

            {plansLoading ? (
              <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2 lg:grid-cols-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-72 sm:h-80 bg-background/60 animate-pulse rounded-xl border" />
                ))}
              </div>
            ) : filteredPlans.length === 0 ? (
              <Card className="border-dashed border-2 mx-0">
                <CardContent className="flex flex-col items-center justify-center py-12 sm:py-16">
                  <div className="p-3 sm:p-4 bg-muted rounded-full mb-4">
                    <FileText className="h-8 w-8 sm:h-10 sm:w-10 text-muted-foreground" />
                  </div>
                  <p className="text-base sm:text-lg font-semibold text-muted-foreground">No plans found</p>
                  <p className="text-xs sm:text-sm text-muted-foreground mt-1 mb-6 text-center max-w-xs px-4">
                    {searchQuery ? "Try adjusting your filters or search terms" : "Get started by creating your first product plan"}
                  </p>
                  {canCreatePlan && (
                    <Button
                      size="sm"
                      onClick={() => setShowCreateDisclaimer(true)}
                      data-testid="button-catalog-create-first-plan"
                    >
                      Create New Plan
                    </Button>
                  )}
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2 lg:grid-cols-3 min-w-0">
                {filteredPlans.map((plan, index) => (
                  <div key={plan.id} className="px-0 sm:px-0 min-w-0">
                    {renderPlanCard(plan, index)}
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="my-templates" className="space-y-6 min-w-0">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-4 min-w-0">
              <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search templates..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>

            {myTemplatesLoading ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 min-w-0">
                {[1, 2, 3].map((i) => (
                  <Card key={i} className="animate-pulse">
                    <CardHeader>
                      <div className="h-4 border rounded w-3/4"></div>
                      <div className="h-3 border rounded w-1/2 mt-2"></div>
                    </CardHeader>
                    <CardContent>
                      <div className="h-20 border rounded"></div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : filteredMyTemplates.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-12">
                  <Plus className="h-12 w-12 text-muted-foreground mb-4" />
                  <p className="text-lg font-medium text-muted-foreground">No templates found</p>
                  <p className="text-sm text-muted-foreground mb-4">
                    Save a plan as a template to see it here
                  </p>
                  {canCreatePlan && (
                    <Button
                      onClick={() => setShowCreateDisclaimer(true)}
                      data-testid="button-catalog-create-from-template-empty"
                    >
                      Create Plan
                    </Button>
                  )}
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 min-w-0">
                {filteredMyTemplates.map((template) => (
                  <Card key={template.id} className="hover:shadow-lg transition-shadow group">
                    <CardHeader>
                      <div className="flex items-start justify-between">
                        <div className="flex-1 min-w-0">
                          <CardTitle className="text-lg truncate">{template.name}</CardTitle>
                          <Badge variant="outline" className="font-mono text-[10px] mt-1">
                            <Hash className="h-3 w-3 mr-1" />
                            {template.templateUid?.slice(0, 8)}
                          </Badge>
                        </div>
                        <Badge variant="outline">My Template</Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <CardDescription className="line-clamp-2">
                        {template.description || "No description provided"}
                      </CardDescription>
                      <div className="flex items-center justify-between pt-2 border-t">
                        <span className="text-xs text-muted-foreground">
                          Created {formatDate(template.createdAt).split(",")[0]}
                        </span>
                        <Button size="sm" onClick={() => handleUseTemplate(template)}>
                          <Copy className="h-4 w-4 mr-1" />
                          Use Template
                        </Button>
                      </div>
                      {renderTemplatePublicationControls(template)}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="global-templates" className="space-y-6">
            <div className="flex items-center gap-4">
              <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search global templates..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>

            {globalTemplatesLoading ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {[1, 2, 3].map((i) => (
                  <Card key={i} className="animate-pulse">
                    <CardHeader>
                      <div className="h-4 border rounded w-3/4"></div>
                      <div className="h-3 border rounded w-1/2 mt-2"></div>
                    </CardHeader>
                    <CardContent>
                      <div className="h-20 border rounded"></div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : filteredGlobalTemplates.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-12">
                  <Globe className="h-12 w-12 text-muted-foreground mb-4" />
                  <p className="text-lg font-medium text-muted-foreground">No global templates found</p>
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {filteredGlobalTemplates.map((template) => (
                  <Card key={template.id} className="hover:shadow-lg transition-shadow group">
                    <CardHeader>
                      <div className="flex items-start justify-between">
                        <div className="flex-1 min-w-0">
                          <CardTitle className="text-lg truncate">{template.name}</CardTitle>
                          <Badge variant="outline" className="font-mono text-[10px] mt-1">
                            <Hash className="h-3 w-3 mr-1" />
                            {template.templateUid?.slice(0, 8)}
                          </Badge>
                        </div>
                        <div className="flex gap-1">
                          {isDefaultTemplate(template) && <Badge>Default</Badge>}
                          <Badge variant="secondary">Global</Badge>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <CardDescription className="line-clamp-2">
                        {template.description || "No description provided"}
                      </CardDescription>
                      <div className="flex items-center justify-between pt-2 border-t">
                        <span className="text-xs text-muted-foreground">
                          Created {formatDate(template.createdAt).split(",")[0]}
                        </span>
                        <Button size="sm" onClick={() => handleUseTemplate(template)}>
                          <Copy className="h-4 w-4 mr-1" />
                          Use Template
                        </Button>
                      </div>
                      {renderTemplatePublicationControls(template)}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="products" className="space-y-6 min-w-0">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 min-w-0">
              {productSections.map((section) => {
                const configuredCount = getProductSectionStats(section);
                return (
                  <Card 
                    key={section.id} 
                    className="hover:shadow-lg transition-shadow cursor-pointer group min-w-0"
                    onClick={() => handleOpenSectionDetail(section)}
                  >
                    <CardHeader>
                      <div className="flex flex-col sm:flex-row items-start gap-3 min-w-0">
                        <div className="p-2 bg-blue-100 rounded-lg text-blue-600 group-hover:bg-blue-200 transition-colors">
                          {section.icon}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between">
                            <CardTitle className="text-lg">{section.name}</CardTitle>
                            <ChevronRight className="h-4 w-4 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                          </div>
                          <CardDescription>{section.description}</CardDescription>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent>
                      <div className="flex items-center justify-between">
                        <div className="text-sm text-muted-foreground">
                          <span className="font-medium text-foreground">{configuredCount}</span> plans configured
                        </div>
                        <Badge variant="outline">{section.fields.length} fields</Badge>
                      </div>
                      <div className="mt-4 flex gap-2">
                        <Button 
                          variant="outline" 
                          size="sm" 
                          className="flex-1"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenSectionDetail(section);
                          }}
                        >
                          <Eye className="h-4 w-4 mr-1" />
                          View Details
                        </Button>
                        <Button 
                          variant="ghost" 
                          size="sm" 
                          className="flex-1"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveTab("plans");
                          }}
                        >
                          View Plans
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            <Card>
              <CardHeader>
                <CardTitle>Product Configuration Summary</CardTitle>
                <CardDescription>Overview of all product configurations across plans</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="text-center p-4 bg-blue-50 rounded-lg">
                    <div className="text-3xl font-bold text-blue-600">{plans.length}</div>
                    <div className="text-sm text-muted-foreground">Total Plans</div>
                  </div>
                  <div className="text-center p-4 bg-green-50 rounded-lg">
                    <div className="text-3xl font-bold text-green-600">
                      {plans.filter(p => p.status === "active").length}
                    </div>
                    <div className="text-sm text-muted-foreground">Active Plans</div>
                  </div>
                  <div className="text-center p-4 bg-purple-50 rounded-lg">
                    <div className="text-3xl font-bold text-purple-600">
                      {productSections.length}
                    </div>
                    <div className="text-sm text-muted-foreground">Product Sections</div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <ProductDetailModal
        open={detailModalOpen}
        onOpenChange={setDetailModalOpen}
        section={selectedSection}
        plans={combinedPlans as Plan[]}
      />
      <DisclaimerDialog
        open={showCreateDisclaimer}
        onOpenChange={setShowCreateDisclaimer}
        onContinue={handleContinueToCreatePlan}
      />
    </div>
  );
}
