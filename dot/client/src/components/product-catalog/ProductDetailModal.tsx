import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Check,
  X,
  ChevronRight,
  Database,
  Phone,
  MessageSquare,
  Globe,
  Radio,
  Wifi,
  CreditCard,
  Signal,
  Settings,
  Info,
} from "lucide-react";
import type { Plan, SimProfile } from "@shared/schema";

interface FieldDefinition {
  key: string;
  label: string;
  description: string;
  type: "boolean" | "number" | "string" | "array" | "object";
  defaultValue?: any;
}

interface ProductSectionConfig {
  id: string;
  name: string;
  icon: React.ReactNode;
  description: string;
  fields: FieldDefinition[];
}

const resourceCatalog: ProductSectionConfig[] = [
  {
    id: "data",
    name: "Data Configuration",
    icon: <Database className="h-5 w-5" />,
    description: "Data allowances, hotspot, FUP policies, and traffic management",
    fields: [
      { key: "generalDataAmount", label: "Data Amount", description: "Base data allocation amount", type: "number" },
      { key: "generalDataUnit", label: "Data Unit", description: "Unit of data measurement (GB/MB)", type: "string" },
      { key: "enableHotspot", label: "Enable Hotspot", description: "Allow mobile hotspot tethering", type: "boolean" },
      { key: "enableDataSharing", label: "Data Sharing", description: "Share data across devices/family", type: "boolean" },
      { key: "fupThreshold", label: "FUP Threshold", description: "Fair usage policy trigger point (%)", type: "number" },
      { key: "fupSpeed", label: "FUP Speed", description: "Reduced speed after FUP (Mbps)", type: "number" },
      { key: "dataBlocks", label: "Data Blocks", description: "Additional data block configurations", type: "array" },
      { key: "trafficLabels", label: "Traffic Labels", description: "Network traffic classification labels", type: "array" },
    ]
  },
  {
    id: "voice",
    name: "Voice Services",
    icon: <Phone className="h-5 w-5" />,
    description: "Voice minutes, overage, voicemail, hunt groups, and AI agents",
    fields: [
      { key: "voiceType", label: "Voice Type", description: "Type of voice service (included/unlimited)", type: "string" },
      { key: "voiceMinutes", label: "Voice Minutes", description: "Included voice minutes", type: "number" },
      { key: "voiceOverageRate", label: "Overage Rate", description: "Per-minute overage charge ($)", type: "number" },
      { key: "enableVoicemail", label: "Voicemail", description: "Enable voicemail service", type: "boolean" },
      { key: "enableHuntGroup", label: "Hunt Groups", description: "Enable call hunt group routing", type: "boolean" },
      { key: "enableAiVoiceAgent", label: "AI Voice Agent", description: "Enable AI-powered voice agent", type: "boolean" },
    ]
  },
  {
    id: "sms",
    name: "SMS Configuration",
    icon: <MessageSquare className="h-5 w-5" />,
    description: "SMS allowances, overage rates, and unlimited messaging",
    fields: [
      { key: "smsType", label: "SMS Type", description: "Type of SMS service (included/unlimited)", type: "string" },
      { key: "smsCount", label: "SMS Count", description: "Included SMS messages", type: "number" },
      { key: "smsOverageRate", label: "Overage Rate", description: "Per-message overage charge ($)", type: "number" },
      { key: "markSmsUnlimited", label: "Unlimited SMS", description: "Mark SMS as unlimited", type: "boolean" },
    ]
  },
  {
    id: "roaming",
    name: "Roaming & IDD",
    icon: <Globe className="h-5 w-5" />,
    description: "International roaming, IDD zones, and RLH configuration",
    fields: [
      { key: "roamingType", label: "Roaming Type", description: "Type of roaming service", type: "string" },
      { key: "roamingCountries", label: "Roaming Countries", description: "Countries with roaming coverage", type: "array" },
      { key: "enableIdd", label: "Enable IDD", description: "Enable international direct dialing", type: "boolean" },
      { key: "iddZones", label: "IDD Zones", description: "IDD rate zone configurations", type: "array" },
      { key: "rlhEnabled", label: "RLH Enabled", description: "Roam-Like-Home enabled", type: "boolean" },
    ]
  },
  {
    id: "shortcodes",
    name: "Shortcodes",
    icon: <Radio className="h-5 w-5" />,
    description: "611, 411, 311, 988 special service shortcode configuration",
    fields: [
      { key: "shortcode611", label: "611 (Customer Service)", description: "Customer service shortcode configuration", type: "object" },
      { key: "shortcode411", label: "411 (Directory)", description: "Directory assistance shortcode configuration", type: "object" },
      { key: "shortcode311", label: "311 (Municipal)", description: "Municipal services shortcode configuration", type: "object" },
      { key: "shortcode988", label: "988 (Mental Health)", description: "Mental health helpline shortcode configuration", type: "object" },
    ]
  },
  {
    id: "network",
    name: "Network Services",
    icon: <Wifi className="h-5 w-5" />,
    description: "QCI priority, network slicing, APN, and satellite services",
    fields: [
      { key: "qciPriority", label: "QCI Priority", description: "Quality of Service class indicator", type: "number" },
      { key: "networkSlice", label: "Network Slice", description: "5G network slice identifier", type: "string" },
      { key: "apnConfig", label: "APN Configuration", description: "Access Point Name settings", type: "object" },
      { key: "enableSatellite", label: "Satellite Service", description: "Enable satellite connectivity", type: "boolean" },
    ]
  },
  {
    id: "wifi_calling",
    name: "WiFi Calling",
    icon: <Signal className="h-5 w-5" />,
    description: "WiFi calling and E911 address requirements",
    fields: [
      { key: "enableWifiCalling", label: "WiFi Calling", description: "Enable WiFi calling service", type: "boolean" },
      { key: "require911Address", label: "Require E911 Address", description: "Collect 9-1-1 emergency address", type: "boolean" },
    ]
  },
  {
    id: "device_management",
    name: "Device Management",
    icon: <Settings className="h-5 w-5" />,
    description: "IMEI blacklisting, device notifications, and webhooks",
    fields: [
      { key: "enableDeviceManagement", label: "Device Management", description: "Enable IMEI-based device control", type: "boolean" },
      { key: "deviceManagementSmsText", label: "Notification SMS", description: "SMS text for blocked device notification", type: "string" },
      { key: "deviceManagementWebhookUrl", label: "Webhook URL", description: "URL for device status webhooks", type: "string" },
    ]
  },
  {
    id: "sim_profile",
    name: "SIM Profile",
    icon: <CreditCard className="h-5 w-5" />,
    description: "Assigned SIM profile for provisioning",
    fields: [
      { key: "simProfileId", label: "SIM Profile ID", description: "Reference to assigned SIM profile", type: "string" },
    ]
  },
  {
    id: "ocs",
    name: "OCS Configuration",
    icon: <CreditCard className="h-5 w-5" />,
    description: "Online Charging System - real-time billing, shared wallets, and charging events",
    fields: [
      { key: "ocsEnabled", label: "OCS Enabled", description: "Enable Online Charging System integration", type: "boolean" },
      { key: "ocsSharedWalletEnabled", label: "Shared Wallet", description: "Enable shared wallet for family/pooled plans", type: "boolean" },
      { key: "ocsSharedWalletId", label: "Wallet ID", description: "Shared wallet identifier", type: "string" },
      { key: "ocsBalanceThreshold", label: "Balance Threshold", description: "Alert threshold for low balance ($)", type: "number" },
      { key: "ocsRatingGroup", label: "Rating Group", description: "Rating group for charging classification", type: "string" },
      { key: "ocsQuotaManagement", label: "Quota Management", description: "How quota is managed (grant/threshold/deny)", type: "string" },
      { key: "ocsBalanceWebhookUrl", label: "Balance Webhook", description: "Webhook URL for balance alerts", type: "string" },
      { key: "ocsTopUpWebhookUrl", label: "Top-Up Webhook", description: "Webhook URL for top-up events", type: "string" },
      { key: "ocsDeductionWebhookUrl", label: "Deduction Webhook", description: "Webhook URL for deduction events", type: "string" },
    ]
  },
  {
    id: "hss",
    name: "HSS Configuration",
    icon: <Signal className="h-5 w-5" />,
    description: "Home Subscriber Server - network policies, APN profiles, and access control",
    fields: [
      { key: "hssEnabled", label: "HSS Enabled", description: "Enable HSS configuration", type: "boolean" },
      { key: "hssApnProfileId", label: "APN Profile ID", description: "Access Point Name profile identifier", type: "string" },
      { key: "hssApnName", label: "APN Name", description: "Access Point Name (e.g., internet.mvno.com)", type: "string" },
      { key: "hssQciValue", label: "QCI Value", description: "QoS Class Identifier (1-9)", type: "number" },
      { key: "hssArpPriority", label: "ARP Priority", description: "Allocation and Retention Priority (1-15)", type: "number" },
      { key: "hssArpPreemptionCapability", label: "Can Preempt", description: "Bearer can preempt other bearers", type: "boolean" },
      { key: "hssArpPreemptionVulnerability", label: "Vulnerable", description: "Bearer can be preempted", type: "boolean" },
      { key: "hssAmbrUplink", label: "AMBR Uplink", description: "Max uplink bandwidth (Mbps)", type: "number" },
      { key: "hssAmbrDownlink", label: "AMBR Downlink", description: "Max downlink bandwidth (Mbps)", type: "number" },
      { key: "hssNetworkAccess3g", label: "3G Access", description: "Allow 3G network access", type: "boolean" },
      { key: "hssNetworkAccess4g", label: "4G/LTE Access", description: "Allow 4G/LTE network access", type: "boolean" },
      { key: "hssNetworkAccess5g", label: "5G Access", description: "Allow 5G network access", type: "boolean" },
      { key: "hssRoamingRestriction", label: "Roaming Restriction", description: "Roaming restriction policy", type: "string" },
    ]
  },
];

interface ProductDetailModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  section: ProductSectionConfig | null;
  plans: Plan[];
}

export function ProductDetailModal({
  open,
  onOpenChange,
  section,
  plans,
}: ProductDetailModalProps) {
  const [selectedPlanId, setSelectedPlanId] = useState<string>("all");

  const { data: simProfiles = [] } = useQuery<SimProfile[]>({
    queryKey: ["/api/sim-profiles"],
    staleTime: 30000,
  });

  const selectedPlan = useMemo(() => {
    if (selectedPlanId === "all") return null;
    return plans.find((p) => p.id === selectedPlanId);
  }, [selectedPlanId, plans]);

  const getFieldValue = (plan: any, fieldKey: string) => {
    if (!plan) return undefined;
    return (plan as any)[fieldKey];
  };

  const isFieldConfigured = (plan: any, fieldKey: string): boolean => {
    const value = getFieldValue(plan, fieldKey);
    if (value === null || value === undefined) return false;
    if (value === "") return false;
    if (typeof value === "boolean") return true;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === "object") return Object.keys(value).length > 0;
    return true;
  };

  const formatValue = (value: any, type: string): string => {
    if (value === null || value === undefined) return "Not set";
    if (value === "") return "Empty";
    if (typeof value === "boolean") return value ? "Enabled" : "Disabled";
    if (Array.isArray(value)) {
      if (value.length === 0) return "None";
      return `${value.length} item(s)`;
    }
    if (typeof value === "object") {
      return JSON.stringify(value, null, 2).substring(0, 100) + (JSON.stringify(value).length > 100 ? "..." : "");
    }
    return String(value);
  };

  const getAssignedSimProfile = (plan: any): SimProfile | undefined => {
    if (!plan?.simProfileId) return undefined;
    return simProfiles.find((sp) => sp.id === plan.simProfileId);
  };

  const currentSection = section || resourceCatalog[0];
  const sectionFields = resourceCatalog.find((s) => s.id === currentSection.id)?.fields || [];

  const configuredPlansCount = useMemo(() => {
    return plans.filter((plan) => 
      sectionFields.some((field) => isFieldConfigured(plan, field.key))
    ).length;
  }, [plans, sectionFields]);

  const unconfiguredPlansCount = plans.length - configuredPlansCount;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[85vh] overflow-hidden flex flex-col">
        <DialogHeader className="flex-shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 rounded-lg text-blue-600">
              {currentSection.icon}
            </div>
            <div>
              <DialogTitle className="text-xl">{currentSection.name}</DialogTitle>
              <DialogDescription>{currentSection.description}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto pr-4">
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-4 flex-shrink-0">
              <div className="flex items-center gap-4">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="bg-green-50 text-green-700">
                    <Check className="h-3 w-3 mr-1" />
                    {configuredPlansCount} configured
                  </Badge>
                  <Badge variant="outline" className="bg-muted text-muted-foreground">
                    <X className="h-3 w-3 mr-1" />
                    {unconfiguredPlansCount} not configured
                  </Badge>
                </div>
              </div>

              <Select value={selectedPlanId} onValueChange={setSelectedPlanId}>
                <SelectTrigger className="w-[250px]">
                  <SelectValue placeholder="Select a plan to inspect" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Plans Overview</SelectItem>
                  {plans.map((plan) => (
                    <SelectItem key={plan.id} value={plan.id}>
                      {plan.name || `Plan ${plan.planIdentifier || plan.id.slice(0, 8)}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {simProfiles.length > 0 && currentSection.id === "sim_profile" && (
              <Card className="flex-shrink-0">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <CreditCard className="h-4 w-4 text-purple-600" />
                    Available SIM Profiles
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                    {simProfiles.map((profile) => (
                      <div
                        key={profile.id}
                        className="p-3 rounded-lg border bg-gradient-to-br from-purple-50 to-blue-50"
                      >
                        <div className="font-medium text-sm">{profile.name}</div>
                        <div className="text-xs text-muted-foreground">
                          MCC: {profile.mcc} / MNC: {profile.mnc}
                        </div>
                        <div className="text-xs text-muted-foreground mt-1">
                          {profile.providerName || "No provider"}
                        </div>
                        {profile.profileCode && (
                          <Badge variant="outline" className="mt-2 text-[10px]">
                            {profile.profileCode}
                          </Badge>
                        )}
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            <Separator className="flex-shrink-0" />

            <div className="space-y-4">
              <div className="text-sm font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-2">
                <Info className="h-4 w-4" />
                Resource Catalog Fields ({sectionFields.length})
              </div>

              <div className="grid gap-3">
                {sectionFields.map((field) => {
                  const isConfigured = selectedPlan
                    ? isFieldConfigured(selectedPlan, field.key)
                    : false;
                  const value = selectedPlan
                    ? getFieldValue(selectedPlan, field.key)
                    : undefined;

                  const configuredCount = plans.filter((p) =>
                    isFieldConfigured(p, field.key)
                  ).length;

                  return (
                    <Card
                      key={field.key}
                      className={`${
                        selectedPlan && isConfigured
                          ? "border-green-200 bg-green-50/50"
                          : selectedPlan && !isConfigured
                          ? "border-border bg-muted/50"
                          : "border-border"
                      }`}
                    >
                      <CardContent className="p-4">
                        <div className="flex items-start justify-between">
                          <div className="flex-1">
                            <div className="flex items-center gap-2">
                              {selectedPlan && (
                                isConfigured ? (
                                  <div className="w-5 h-5 rounded-full bg-green-100 flex items-center justify-center">
                                    <Check className="h-3 w-3 text-green-600" />
                                  </div>
                                ) : (
                                  <div className="w-5 h-5 rounded-full bg-muted flex items-center justify-center">
                                    <X className="h-3 w-3 text-muted-foreground" />
                                  </div>
                                )
                              )}
                              <span className="font-medium">{field.label}</span>
                              <Badge variant="outline" className="text-[10px] font-mono">
                                {field.key}
                              </Badge>
                            </div>
                            <p className="text-sm text-muted-foreground mt-1 ml-7">
                              {field.description}
                            </p>

                            {selectedPlan && (
                              <div className="mt-2 ml-7 p-2 bg-background rounded border text-sm">
                                <span className="text-muted-foreground mr-2">Value:</span>
                                <span className={isConfigured ? "text-foreground" : "text-muted-foreground italic"}>
                                  {formatValue(value, field.type)}
                                </span>
                              </div>
                            )}
                          </div>

                          {!selectedPlan && (
                            <div className="text-right">
                              <div className="text-sm font-medium">
                                {configuredCount}/{plans.length}
                              </div>
                              <div className="text-xs text-muted-foreground">plans configured</div>
                              <div className="mt-2 w-20 h-2 border rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-green-500 transition-all"
                                  style={{
                                    width: `${plans.length > 0 ? (configuredCount / plans.length) * 100 : 0}%`,
                                  }}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>

              {selectedPlan && currentSection.id === "sim_profile" && (
                <Card className="border-purple-200 bg-purple-50/50 mt-4">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-medium">
                      Assigned SIM Profile
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {getAssignedSimProfile(selectedPlan) ? (
                      <div className="space-y-2">
                        <div className="font-medium">
                          {getAssignedSimProfile(selectedPlan)?.name}
                        </div>
                        <div className="text-sm text-muted-foreground">
                          MCC: {getAssignedSimProfile(selectedPlan)?.mcc} / MNC:{" "}
                          {getAssignedSimProfile(selectedPlan)?.mnc}
                        </div>
                        <div className="text-sm text-muted-foreground">
                          Provider: {getAssignedSimProfile(selectedPlan)?.providerName || "N/A"}
                        </div>
                      </div>
                    ) : (
                      <div className="text-muted-foreground italic">No SIM profile assigned</div>
                    )}
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </div>

        <div className="flex-shrink-0 pt-4 border-t flex justify-end">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export { resourceCatalog };
export type { ProductSectionConfig, FieldDefinition };
