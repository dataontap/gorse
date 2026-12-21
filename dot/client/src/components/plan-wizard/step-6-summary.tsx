import { useFormContext } from "react-hook-form";
import { planCommunicationsSchema } from "@shared/communications-policy";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { FormField, FormItem, FormControl, FormLabel, FormDescription, FormMessage } from "@/components/ui/form";
import { usePlanWizard } from "@/hooks/use-plan-wizard";
import { BrandPortalPolicySummary } from "@/components/captive-portal-settings";
import { 
  Check, 
  Settings, 
  Database, 
  Phone, 
  MessageSquare, 
  DollarSign,
  AlertTriangle,
  Rocket,
  Edit,
  Globe,
  Save,
  Wifi,
  Home,
  MapPin,
  Network,
  Webhook,
  Shield,
  Download,
  FileText,
  Sparkles,
  RotateCcw,
  Archive,
  Users,
  Zap,
  Clock,
  Tag,
  Info,
  Eye,
  Copy,
  Ban,
  ArrowRight,
  Cpu,
  Key,
  Signal,
  AlertCircle,
  ExternalLink
} from "lucide-react";
import { COUNTRIES, ELIGIBILITY_OPTIONS, DEPLOYMENT_OPTIONS, getChannelDisplay, QCI_PRIORITIES, TRAFFIC_LABELS } from "@/lib/constants";
import { useCarrierNetworks } from "@/hooks/use-carrier-networks";
import type { NetworkSteeringCountryConfig } from "@shared/schema";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Link } from "wouter";
import { useState, useEffect, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import SaveTemplateDialog from "./save-template-dialog";
import SelectTemplateDialog from "./select-template-dialog";
import StepNavigationButtons from "./step-navigation-buttons";
import WorldMap from "./world-map";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";

interface SupportedCountry {
  id: string;
  countryName: string;
  countryCode: string;
  isActive: boolean;
  addedAt: string;
  updatedAt: string;
}

interface SimProfile {
  id: string;
  name: string;
  displayName: string | null;
  description: string | null;
  profileCode: string;
  hasKey1: boolean;
  hasKey2: boolean;
  mcc: string | null;
  mnc: string | null;
  providerName: string | null;
  profileType: string | null;
  voiceEnabled: boolean;
  smsEnabled: boolean;
  roamingEnabled: boolean;
  coverageCountries: string[];
  isActive: boolean;
  imsiCount?: number;
}

interface TaxEstimationSummaryProps {
  state: string;
  price: number;
  dataArpuPercent: number;
  accessArpuPercent: number;
  voiceArpuPercent: number;
  ildVoiceArpuPercent: number;
  smsArpuPercent: number;
}

function TaxEstimationSummary({ state, price, dataArpuPercent, accessArpuPercent, voiceArpuPercent, ildVoiceArpuPercent, smsArpuPercent }: TaxEstimationSummaryProps) {
  const { data: taxEstimate, isLoading } = useQuery({
    queryKey: ['/api/tax/calculate', state, price, dataArpuPercent, accessArpuPercent, voiceArpuPercent, ildVoiceArpuPercent, smsArpuPercent],
    queryFn: async () => {
      if (!state || price <= 0) return null;
      const response = await fetch('/api/tax/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state,
          arpu: price,
          dataArpuPercent,
          accessArpuPercent,
          voiceArpuPercent,
          ildVoiceArpuPercent,
          smsArpuPercent,
        }),
      });
      if (!response.ok) throw new Error('Failed to calculate tax');
      return response.json();
    },
    enabled: !!state && price > 0,
  });

  if (isLoading) {
    return (
      <div className="mt-4 pt-4 border-t">
        <p className="text-sm text-muted-foreground">Calculating tax estimate...</p>
      </div>
    );
  }

  if (!taxEstimate) {
    return null;
  }

  return (
    <div className="mt-4 pt-4 border-t">
      <h5 className="text-sm font-medium text-foreground mb-2 flex items-center gap-1">
        <DollarSign className="w-3 h-3" />
        Tax Estimation ({state})
      </h5>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="bg-green-50 dark:bg-transparent dark:border dark:border-green-800 p-2 rounded">
          <span className="text-muted-foreground block">Total Tax</span>
          <span className="font-semibold text-green-700 dark:text-green-300">${taxEstimate.totalCommunicationTax.toFixed(2)}</span>
        </div>
        <div className="bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 p-2 rounded">
          <span className="text-muted-foreground block">Effective Rate</span>
          <span className="font-semibold text-blue-700 dark:text-blue-300">{taxEstimate.effectiveTaxRate.toFixed(2)}%</span>
        </div>
      </div>
      <div className="mt-2 text-xs text-muted-foreground">
        <span className="block">ARPU Split: Data {dataArpuPercent}% | Access {accessArpuPercent}% | Voice {voiceArpuPercent}% | ILD {ildVoiceArpuPercent}% | SMS {smsArpuPercent}%</span>
      </div>
    </div>
  );
}

interface Step6SummaryProps {
  onEditStep: (step: number) => void;
  onForkAndSave?: () => Promise<any>;
  isMyPlanEdit?: boolean;
  hasUnsavedChanges?: boolean;
  subscriberMode?: boolean;
}

export default function Step6Summary({ onEditStep, onForkAndSave, isMyPlanEdit, hasUnsavedChanges, subscriberMode }: Step6SummaryProps) {
  const form = useFormContext();
  const { deployPlan, isCreating, isDeploying, mode } = usePlanWizard();
  const { toast } = useToast();
  const { carriersByCountry } = useCarrierNetworks();
  const [showDeployModal, setShowDeployModal] = useState(false);
  const [showForkConfirm, setShowForkConfirm] = useState(false);
  const [isForkSaving, setIsForkSaving] = useState(false);
  const [cfoEstimateModal, setCFOEstimateModal] = useState(false);
  const [cfoEstimate, setCFOEstimate] = useState<any>(null);
  const [cfoEstimateError, setCFOEstimateError] = useState<string | null>(null);
  const [isGeneratingEstimate, setIsGeneratingEstimate] = useState(false);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [showWorldMap, setShowWorldMap] = useState(false);
  const [showSelectTemplate, setShowSelectTemplate] = useState(false);
  const [isGeneratingFCCLabel, setIsGeneratingFCCLabel] = useState(false);
  const [showSimProfileModal, setShowSimProfileModal] = useState(false);
  const [showImpactedDetails, setShowImpactedDetails] = useState(false);


  const watchedValues = form.watch();
  const communicationsPlan = planCommunicationsSchema.parse(watchedValues.communicationsRouting ?? {});
  const deploymentType = form.watch('deploymentType');
  const selectedHomeCountry = watchedValues.country;

  const isNewPlan = !watchedValues.id && watchedValues.status !== 'active';
  const impactedCustomerCount = useMemo(() => {
    if (isNewPlan) return 0;
    return Math.floor(Math.random() * 10001);
  }, [isNewPlan]);
  const enableRoaming = watchedValues.enableRoaming;
  const roamingCoverage = watchedValues.roamingCoverage;
  const selectedRoamingCountries = watchedValues.selectedRoamingCountries || [];
  const dataBlocks = watchedValues.dataBlocks || [];
  const webhooks = watchedValues.webhooks || [];
  const voiceType = watchedValues.voiceType;
  const smsType = watchedValues.smsType;
  const enableIdd = watchedValues.enableIdd;

  // Fetch SIM profiles for auto-assignment
  const { data: simProfiles = [] } = useQuery<SimProfile[]>({
    queryKey: ["/api/sim-profiles"],
  });

  // Auto-assign SIM profile based on plan configuration
  const autoAssignedSimProfile = useMemo(() => {
    if (simProfiles.length === 0) return null;

    // Logic for SIM profile auto-assignment:
    // 1. Roaming + Voice → Global-1 (204/04 Vodafone)
    // 2. US Home → Dot-US (310/410)
    // 3. Mexico Home → Dot-MX (334/020)
    // 4. Global Data-Only (roaming + no voice) → Global-2 (310/950 Telna)

    const hasVoice = voiceType !== "NoVoice";
    const homeCountries = Array.isArray(selectedHomeCountry) ? selectedHomeCountry : [selectedHomeCountry].filter(Boolean);
    const isUSHome = homeCountries.includes("United States");
    const isMexicoHome = homeCountries.includes("Mexico");
    const isGlobalDataOnly = enableRoaming && !hasVoice;
    const isRoamingWithVoice = enableRoaming && hasVoice;

    // Priority: Roaming+Voice → Home country → Global data
    if (isRoamingWithVoice) {
      return simProfiles.find(p => p.profileCode === "GLOBAL-1") || null;
    }
    if (isUSHome) {
      return simProfiles.find(p => p.profileCode === "Dot-US") || null;
    }
    if (isMexicoHome) {
      return simProfiles.find(p => p.profileCode === "Dot-MX") || null;
    }
    if (isGlobalDataOnly) {
      return simProfiles.find(p => p.profileCode === "GLOBAL-2") || null;
    }
    
    // Default to Dot-US for other cases
    return simProfiles.find(p => p.profileCode === "Dot-US") || simProfiles[0] || null;
  }, [simProfiles, selectedHomeCountry, enableRoaming, voiceType]);

  // Auto-set simProfileId when auto-assignment changes
  useEffect(() => {
    if (!subscriberMode && autoAssignedSimProfile && mode !== "view") {
      const currentProfileId = form.getValues("simProfileId");
      if (currentProfileId !== autoAssignedSimProfile.id) {
        form.setValue("simProfileId", autoAssignedSimProfile.id);
      }
    }
  }, [autoAssignedSimProfile, form, mode]);
  const promotion = watchedValues.promotion;
  const channels = watchedValues.channels || [];

  // Fetch supported roaming countries for "allCountries" mode
  const { data: supportedCountries = [] } = useQuery<SupportedCountry[]>({
    queryKey: ["/api/supported-roaming-countries"],
    enabled: enableRoaming && roamingCoverage === 'allCountries',
  });

  const handleDeploy = async () => {
    setShowDeployModal(false);
    try {
      await deployPlan();
      toast({
        title: "Success",
        description: "Plan has been deployed successfully!",
      });
    } catch (error) {
      // Error is already handled by the mutation
      console.error('Deployment failed:', error);
    }
  };

  const generateCFOEstimate = async () => {
    setIsGeneratingEstimate(true);
    setCFOEstimateError(null);
    try {
      console.log('Sending plan data to AI:', watchedValues);

      // Include existing plan ID if in edit mode
      const payload = {
        ...watchedValues,
        planId: mode === 'edit' ? form.getValues('id') : undefined
      };

      const response = await fetch('/api/ai/cfo-estimate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      console.log('Response status:', response.status);

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        console.error('API Error Response:', response.status, errorData);
        const errorMessage = errorData.error || `Server error: ${response.status}`;
        setCFOEstimateError(errorMessage);
        throw new Error(errorMessage);
      }

      const estimate = await response.json();
      console.log('CFO Estimate received:', estimate);
      setCFOEstimate(estimate);
      setCFOEstimateError(null);
      
      toast({
        title: "Analysis Complete",
        description: estimate?.saved
          ? "CFO profitability analysis has been generated and saved."
          : "CFO profitability analysis has been generated.",
      });
    } catch (error) {
      console.error('Full error details:', error);
      const errorMsg = error instanceof Error ? error.message : 'Failed to generate CFO estimate. Please try again.';
      setCFOEstimateError(errorMsg);
    } finally {
      setIsGeneratingEstimate(false);
    }
  };

  const handleCFOEstimate = () => {
    setCFOEstimateModal(true);
    if (!cfoEstimate) {
      generateCFOEstimate();
    }
  };

  const generateFCCBroadbandLabel = async () => {
    setIsGeneratingFCCLabel(true);
    try {
      const response = await fetch('/api/generate-fcc-label', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(watchedValues),
      });

      if (!response.ok) {
        throw new Error('Failed to generate FCC label');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `FCC-Broadband-Facts-${watchedValues.name || 'Plan'}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);

      toast({
        title: "FCC Label Generated",
        description: "Broadband Facts label has been downloaded successfully.",
      });
    } catch (error) {
      console.error('Error generating FCC label:', error);
      toast({
        title: "Error",
        description: "Failed to generate FCC Broadband Facts label.",
        variant: "destructive",
      });
    } finally {
      setIsGeneratingFCCLabel(false);
    }
  };

  const handleSaveToCurrentTemplate = () => {
    setShowSelectTemplate(true);
  };

  const handleSaveAsNewTemplate = () => {
    setShowSaveTemplate(true);
  };

  const getHomeCountryDisplay = () => {
    const countries = Array.isArray(selectedHomeCountry) ? selectedHomeCountry : [selectedHomeCountry].filter(Boolean);
    if (countries.length === 0) return 'Not selected';
    return countries.map(c => {
      const found = COUNTRIES.find(cc => cc.value === c);
      return found ? found.label : c;
    }).join(', ');
  };

  const getRoamingCountriesDisplay = () => {
    if (!enableRoaming) {
      return [];
    }

    if (roamingCoverage === 'allCountries') {
      // Return all supported countries from the API
      return supportedCountries
        .filter((country: any) => country.isActive)
        .map((country: any) => country.countryName);
    } else if (roamingCoverage === 'specificCountries') {
      // Return manually selected countries
      if (!selectedRoamingCountries || selectedRoamingCountries.length === 0) {
        return [];
      }
      return selectedRoamingCountries.map((countryName: string) => {
        const country = COUNTRIES.find(c => c.value === countryName);
        return country ? country.label : countryName;
      });
    }

    return [];
  };

  const getPromotionDisplay = () => {
    switch (promotion) {
      case 'firstMonthFree':
        return '1st month free';
      case 'secondMonthFree':
        return '2nd month free';
      case 'none':
      default:
        return 'No promotion';
    }
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-8" data-testid="step-6-summary">
      <div className="mb-8">
        <h2 className="text-2xl font-semibold text-foreground mb-2">Step 6 of 6: {subscriberMode ? "Plan summary" : "Summary & Deploy"}</h2>
        <p className="text-muted-foreground">{subscriberMode ? "Choose a section to edit your draft." : "Review your comprehensive plan configuration and deploy to users."}</p>

                {/* Action Buttons Row - Mobile Responsive */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:items-center gap-3 mt-6">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowWorldMap(true)}
                    className="flex items-center justify-center gap-2 text-sm px-3"
                    data-testid="button-view-map"
                  >
                    <MapPin className="w-4 h-4" />
                    <span>Map</span>
                  </Button>

                  {!subscriberMode && <>
                  <Button
                    variant="outline"
                    onClick={generateFCCBroadbandLabel}
                    disabled={isGeneratingFCCLabel}
                    className="flex items-center justify-center gap-2 text-sm"
                    data-testid="button-generate-fcc-label"
                  >
                    <Download className="w-4 h-4" />
                    <span className="hidden sm:inline">{isGeneratingFCCLabel ? 'Generating...' : 'FCC Facts Label'}</span>
                    <span className="sm:hidden">{isGeneratingFCCLabel ? 'Generating...' : 'FCC Label'}</span>
                  </Button>

                  <Button
                    variant="outline"
                    onClick={handleSaveToCurrentTemplate}
                    className="flex items-center justify-center gap-2 text-sm"
                    data-testid="button-save-to-current"
                  >
                    <Save className="w-4 h-4" />
                    <span className="hidden sm:inline">Save to Current Template</span>
                    <span className="sm:hidden">Save Current</span>
                  </Button>

                  <Button
                    variant="outline"
                    onClick={handleSaveAsNewTemplate}
                    className="flex items-center justify-center gap-2 text-sm"
                    data-testid="button-save-as-new"
                  >
                    <Archive className="w-4 h-4" />
                    <span className="hidden sm:inline">Save as New Template</span>
                    <span className="sm:hidden">Save New</span>
                  </Button>

                  <Button
                    variant="outline"
                    onClick={() => {
                      form.reset();
                      toast({
                        title: "Template Cleared",
                        description: "All form data has been reset to start fresh.",
                      });
                    }}
                    className="flex items-center justify-center gap-2 text-sm"
                    data-testid="button-clear-template"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span className="hidden sm:inline">Clear Template</span>
                    <span className="sm:hidden">Clear</span>
                  </Button>
                  </>}
                </div>
              </div>

              <div className="space-y-6">
                {/* KYC Section Summary */}
                {watchedValues.applyDeviceManagement && (
                  <Card className="border-red-100 dark:border-red-800 bg-red-50/10 dark:bg-transparent">
                    <CardHeader>
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-lg text-red-900 dark:text-red-200 flex items-center gap-2">
                          <Shield className="w-5 h-5 text-red-600 dark:text-red-400" />
                          Device Management Configuration
                        </CardTitle>
                        <Button 
                          variant="outline" 
                          size="sm"
                          type="button"
                          aria-label="Edit device management"
                          onClick={() => onEditStep(1)}
                        >
                          <Edit className="w-4 h-4" />
                        </Button>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400 font-medium bg-background p-3 rounded-lg border border-red-100 dark:border-red-800">
                        <AlertCircle className="h-4 w-4" />
                        IMEI Blacklist Enforcement Enabled
                      </div>

                      <FormField
                        control={form.control}
                        name="deviceManagementSmsText"
                        render={({ field }) => {
                          const charCount = field.value?.length || 0;
                          const maxChars = 160;
                          return (
                            <FormItem>
                              <FormLabel className="flex items-center gap-2 text-foreground">
                                <MessageSquare className="h-4 w-4" />
                                Disconnection SMS Message
                              </FormLabel>
                              <FormControl>
                                <div className="space-y-1">
                                  <Textarea 
                                    placeholder="Enter the message to send to users when their device is blocked..." 
                                    className="min-h-[80px] bg-background"
                                    maxLength={maxChars}
                                    {...field}
                                  />
                                  <div className="flex justify-between items-center text-[10px] text-muted-foreground">
                                    <span>{charCount}/{maxChars} characters</span>
                                    {charCount > 0 && (
                                      <span>{Math.ceil(charCount / 160)} SMS segment</span>
                                    )}
                                  </div>
                                </div>
                              </FormControl>
                              <FormDescription className="text-xs">
                                Template: Your service using this device will be disconnected due to policy. Please contact customer service.
                              </FormDescription>
                              <FormMessage />
                            </FormItem>
                          );
                        }}
                      />

                      <FormField
                        control={form.control}
                        name="deviceManagementWebhookUrl"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="flex items-center gap-2 text-foreground">
                              <Globe className="h-4 w-4" />
                              Security Event Webhook URL
                            </FormLabel>
                            <FormControl>
                              <Input 
                                placeholder="https://api.your-system.com/webhooks/security-events" 
                                className="bg-background"
                                {...field} 
                              />
                            </FormControl>
                            <FormDescription className="text-xs">
                              URL to receive security event notifications.
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </CardContent>
                  </Card>
                )}

                <Card data-testid="kyc-summary">
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <CardTitle className="text-lg text-primary flex items-center gap-2">
                        <Shield className="w-5 h-5" />
                        KYC Requirements
                      </CardTitle>
                      <Button 
                        variant="outline" 
                        size="sm"
                        type="button"
                        aria-label="Edit KYC requirements"
                        onClick={() => onEditStep(5)}
                      >
                        <Edit className="w-4 h-4" />
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">KYC Required:</span>
                        <Badge variant={watchedValues.kycRequired ? "default" : "secondary"}>
                          {watchedValues.kycRequired ? 'Yes' : 'No'}
                        </Badge>
                      </div>
                      
                      {watchedValues.kycRequired && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-4">
                          <div className="flex items-center gap-2 text-sm">
                            <Check className={`w-4 h-4 ${watchedValues.kycRealNameRequired ? 'text-green-500' : 'text-muted-foreground'}`} />
                            <span className={watchedValues.kycRealNameRequired ? 'text-foreground' : 'text-muted-foreground'}>Real Name</span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <Check className={`w-4 h-4 ${watchedValues.kycVerifiedIdRequired ? 'text-green-500' : 'text-muted-foreground'}`} />
                            <span className={watchedValues.kycVerifiedIdRequired ? 'text-foreground' : 'text-muted-foreground'}>Verified ID</span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <Check className={`w-4 h-4 ${watchedValues.kycVerifiedAddressRequired ? 'text-green-500' : 'text-muted-foreground'}`} />
                            <span className={watchedValues.kycVerifiedAddressRequired ? 'text-foreground' : 'text-muted-foreground'}>Verified Address</span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <Check className={`w-4 h-4 ${watchedValues.kycVerifyBiometrics ? 'text-green-500' : 'text-muted-foreground'}`} />
                            <span className={watchedValues.kycVerifyBiometrics ? 'text-foreground' : 'text-muted-foreground'}>Biometrics</span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <Check className={`w-4 h-4 ${watchedValues.kycEsimAuthenticate ? 'text-green-500' : 'text-muted-foreground'}`} />
                            <span className={watchedValues.kycEsimAuthenticate ? 'text-foreground' : 'text-muted-foreground'}>eSIM Auth</span>
                          </div>
                          <div className="flex items-center gap-2 text-sm">
                            <Check className={`w-4 h-4 ${watchedValues.kycRegisterNfcCard ? 'text-green-500' : 'text-muted-foreground'}`} />
                            <span className={watchedValues.kycRegisterNfcCard ? 'text-foreground' : 'text-muted-foreground'}>NFC Card</span>
                          </div>
                        </div>
                      )}
                      {/* WiFi Calling Summary */}
                      <div className="flex items-center justify-between pt-2 border-t mt-2">
                        <span className="text-sm font-medium flex items-center gap-1">
                          <Wifi className="w-4 h-4 text-blue-500" />
                          WiFi Calling:
                        </span>
                        <Badge variant={watchedValues.enableWifiCalling ? "default" : "secondary"}>
                          {watchedValues.enableWifiCalling ? 'Enabled' : 'Disabled'}
                        </Badge>
                      </div>
                      {watchedValues.enableWifiCalling && (
                        <div className="pl-5 text-xs text-muted-foreground mt-1 space-y-1">
                          {watchedValues.require911Address ? (
                            <div className="flex items-center gap-1">
                              <Check className="w-3 h-3 text-green-500" />
                              9-1-1 Address Collection Required
                            </div>
                          ) : (
                            <div className="flex items-center gap-1 text-muted-foreground">
                              <Check className="w-3 h-3" />
                              9-1-1 Address Collection Not Required
                            </div>
                          )}
                          {watchedValues.restrictServiceInRoamCountries && (
                            <div className="flex items-center gap-1 text-red-500">
                              <AlertCircle className="w-3 h-3" />
                              WiFi Calling Restricted in Roam Countries
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
        {/* Enhanced Step 1 Summary - Plan Information with Satellite & Regulatory */}
        <Card data-testid="step-1-summary">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 bg-primary text-white rounded-full flex items-center justify-center">
                  <span className="text-sm font-medium">1</span>
                </div>
                <CardTitle className="text-lg text-primary flex items-center gap-2">
                  <Info className="w-5 h-5" />
                  Plan Information & Network Configuration
                </CardTitle>
              </div>
              <Button 
                variant="outline" 
                size="sm"
                type="button"
                aria-label="Edit plan information"
                onClick={() => onEditStep(1)}
                data-testid="button-edit-step-1"
              >
                <Edit className="w-4 h-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Basic Information - Mobile Responsive */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 text-sm">
              <div>
                <Label className="font-medium text-foreground flex items-center gap-2">
                  <Tag className="w-4 h-4" />
                  Plan Name:
                </Label>
                <p className="text-muted-foreground font-medium break-words">{watchedValues.name || 'Not specified'}</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <span className="text-muted-foreground">Eligibility:</span>
                <span className="font-medium">{watchedValues.eligibility || 'Not specified'}</span>
              </div>
              {watchedValues.eligibility === "Pooled" && watchedValues.maxPooledLines && (
                <div className="grid grid-cols-2 gap-2">
                  <span className="text-muted-foreground">Max Pooled Lines:</span>
                  <span className="font-medium">{watchedValues.maxPooledLines}</span>
                </div>
              )}
              {watchedValues.eligibility === "Shared" && watchedValues.maxSharedLines && (
                <div className="grid grid-cols-2 gap-2">
                  <span className="text-muted-foreground">Max Shared Lines:</span>
                  <span className="font-medium">{watchedValues.maxSharedLines}</span>
                </div>
              )}
              <div className="sm:col-span-2">
                <Label className="font-medium text-foreground">Description:</Label>
                <p className="text-muted-foreground italic break-words">{watchedValues.description || 'No description provided'}</p>
              </div>
              <div className="sm:col-span-1">
                <Label className="font-medium text-foreground">External SKU:</Label>
                <p className="text-muted-foreground break-words">{watchedValues.externalSku || 'None'}</p>
              </div>
              <div className="sm:col-span-1">
                <Label className="font-medium text-foreground flex items-center gap-2">
                  <Shield className="w-4 h-4" />
                  Service Profile:
                </Label>
                <ServiceProfileSummary profileId={watchedValues.serviceProfileId} />
              </div>
              <div className="sm:col-span-1">
                <Label className="font-medium text-foreground flex items-center gap-2">
                  <Shield className="w-4 h-4" />
                  Owning Brand:
                </Label>
                <BrandSummary brandId={watchedValues.brandId} />
              </div>
            </div>

            <Separator />

            {/* Regulatory IDs Section */}
            <div className="bg-yellow-50 dark:bg-transparent dark:border dark:border-yellow-800 rounded-lg p-4">
              <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                <Shield className="w-4 h-4 text-yellow-600 dark:text-yellow-400" />
                Regulatory Compliance
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                {(Array.isArray(selectedHomeCountry) ? selectedHomeCountry : [selectedHomeCountry]).includes('United States') && (
                  <div>
                    <Label className="font-medium text-foreground">FCC Unique Plan ID:</Label>
                    <p className="text-muted-foreground break-words">{watchedValues.fccUniquePlanId || 'Not specified'}</p>
                  </div>
                )}
                {(Array.isArray(selectedHomeCountry) ? selectedHomeCountry : [selectedHomeCountry]).includes('Mexico') && (
                  <div>
                    <Label className="font-medium text-foreground">Mexico Regulatory ID:</Label>
                    <p className="text-muted-foreground break-words">{watchedValues.mexRegulatorId || 'Not specified'}</p>
                  </div>
                )}
                {!watchedValues.fccUniquePlanId && !watchedValues.mexRegulatorId && (
                  <p className="text-muted-foreground italic sm:col-span-2">No regulatory IDs configured</p>
                )}
              </div>
            </div>

            {/* Enhanced Roaming Configuration */}
            <div className="bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-4">
              <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Complete Roaming Configuration
              </h4>

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label className="font-medium text-foreground">Roaming Status:</Label>
                  <Badge variant={enableRoaming ? "default" : "secondary"}>
                    {enableRoaming ? 'Enabled' : 'Disabled'}
                  </Badge>
                </div>

                {enableRoaming && (
                  <>
                    <div className="bg-background rounded-lg p-3 border">
                      <div className="grid grid-cols-2 gap-4 text-sm">
                        <div>
                          <Label className="font-medium text-foreground">Roaming Type:</Label>
                          <p className="text-muted-foreground">
                            {watchedValues.roamingType === 'RoamLikeHome' ? 'Roam Like Home' : 
                             watchedValues.roamingType === 'PAYG' ? 'Pay As You Go' : 'Not configured'}
                          </p>
                        </div>
                        {watchedValues.roamingType === 'RoamLikeHome' && (
                          <>
                            <div>
                              <Label className="font-medium text-foreground">Timeframe:</Label>
                              <p className="text-muted-foreground">{watchedValues.rlhTimeframe || 'Not set'}</p>
                            </div>
                            <div className="col-span-2">
                              <Label className="font-medium text-foreground">Enabled Services:</Label>
                              <div className="flex gap-2 mt-1">
                                {watchedValues.rlhOutgoingTalk && <Badge variant="outline">Talk</Badge>}
                                {watchedValues.rlhOutgoingText && <Badge variant="outline">Text</Badge>}
                                {watchedValues.rlhDataUsage && <Badge variant="outline">Data</Badge>}
                                {!watchedValues.rlhOutgoingTalk && !watchedValues.rlhOutgoingText && !watchedValues.rlhDataUsage && (
                                  <span className="text-muted-foreground text-sm">No services enabled</span>
                                )}
                              </div>
                            </div>
                            {watchedValues.rlhWebhookUrl && (
                              <div className="col-span-2">
                                <Label className="font-medium text-foreground">RLH Webhook URL:</Label>
                                <p className="text-muted-foreground text-xs break-all">{watchedValues.rlhWebhookUrl}</p>
                              </div>
                            )}
                          </>
                        )}
                        {watchedValues.roamingType === 'PAYG' && (
                          <div className="col-span-2">
                            <Label className="font-medium text-foreground">Copy from Home:</Label>
                            <div className="flex gap-2 mt-1">
                              {watchedValues.paygCopyTalk && <Badge variant="outline">Talk</Badge>}
                              {watchedValues.paygCopyText && <Badge variant="outline">Text</Badge>}
                              {watchedValues.paygCopyData && <Badge variant="outline">Data</Badge>}
                              {!watchedValues.paygCopyTalk && !watchedValues.paygCopyText && !watchedValues.paygCopyData && (
                                <span className="text-muted-foreground text-sm">Nothing copied from home</span>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Home/Roam Countries Section */}
        <Card data-testid="countries-summary">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-lg text-green-600 flex items-center gap-2">
                <MapPin className="w-5 h-5" />
                Coverage Areas
              </CardTitle>
              <Button 
                variant="outline" 
                size="sm"
                onClick={() => setShowWorldMap(true)}
                data-testid="button-view-world-map"
              >
                <Eye className="w-4 h-4 mr-2" />
                View Map
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-6">
              {/* Home Country */}
              <div className="bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-4">
                <h4 className="font-medium text-blue-800 dark:text-blue-200 mb-3 flex items-center gap-2">
                  <Home className="w-4 h-4" />
                  Home Network
                </h4>
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <Badge variant="default" className="bg-blue-600 text-xs sm:text-sm">
                      {getHomeCountryDisplay()}
                    </Badge>
                  </div>
                  <p className="text-sm text-blue-700 dark:text-blue-300">Primary network coverage area</p>
                  {(() => {
                    const steeringConfig = watchedValues.networkSteeringConfig as Record<string, NetworkSteeringCountryConfig> | undefined;
                    const homeCountries = Array.isArray(selectedHomeCountry) ? selectedHomeCountry : [selectedHomeCountry].filter(Boolean);
                    const countriesWithSteering = homeCountries.filter((c: string) => steeringConfig?.[c]?.enabled);
                    if (countriesWithSteering.length === 0) return null;
                    const modeLabels: Record<string, string> = {
                      automated: "Automated Steering",
                      userSteering: "User Steering",
                      costBased: "Cost Based Steering",
                      experienceBased: "Experience Based Steering",
                    };
                    return (
                      <div className="mt-3 space-y-2">
                        <p className="text-xs font-medium text-blue-800 dark:text-blue-200 flex items-center gap-1">
                          <Network className="w-3.5 h-3.5" />
                          Network Steering
                        </p>
                        {countriesWithSteering.map((c: string) => {
                          const cfg = steeringConfig![c];
                          const carriers = carriersByCountry[c] || [];
                          const carrierPriorities = cfg.carrierPriorities || {};
                          const priorityLabels: Record<string, string> = { primary: "Primary", secondary: "Secondary", tertiary: "Tertiary" };
                          const priorityOrder = ["primary", "secondary", "tertiary"];
                          const orderedCarriers = Object.entries(carrierPriorities)
                            .sort((a, b) => priorityOrder.indexOf(a[1]) - priorityOrder.indexOf(b[1]));
                          return (
                            <div key={c} className="bg-white/60 dark:bg-transparent dark:border dark:border-blue-800/60 rounded p-2 text-xs space-y-1">
                              <div className="flex items-center justify-between">
                                <span className="font-medium text-blue-900 dark:text-blue-100">{c}</span>
                                <Badge variant="outline" className="text-[10px]">{modeLabels[cfg.steeringMode] || cfg.steeringMode}</Badge>
                              </div>
                              {orderedCarriers.length > 0 ? (
                                <div className="space-y-0.5">
                                  <p className="text-blue-700 dark:text-blue-300 font-medium">Network Preference</p>
                                  {orderedCarriers.map(([carrier, priority]) => (
                                    <div key={carrier} className="flex items-center justify-between">
                                      <span className="text-blue-900 dark:text-blue-200">{carrier}</span>
                                      <Badge variant="secondary" className="text-[10px]">{priorityLabels[priority] || priority}</Badge>
                                    </div>
                                  ))}
                                </div>
                              ) : carriers.length > 0 && (
                                <div className="flex gap-1 flex-wrap">
                                  {carriers.map((carrier: string) => (
                                    <Badge key={carrier} variant="secondary" className="text-[10px]">{carrier}</Badge>
                                  ))}
                                </div>
                              )}
                              {cfg.steeringMode === "userSteering" && (
                                <p className="text-blue-600 dark:text-blue-400">Notify via {cfg.notificationType === "push" ? "Push" : "SMS"}</p>
                              )}
                              {cfg.steeringMode === "costBased" && (cfg.maxPricePerMb || cfg.maxPricePerMinute || cfg.maxPricePerSms) && (
                                <p className="text-blue-600 dark:text-blue-400">
                                  Thresholds: {cfg.maxPricePerMb ? `$${cfg.maxPricePerMb}/MB` : ""}{cfg.maxPricePerMinute ? ` $${cfg.maxPricePerMinute}/min` : ""}{cfg.maxPricePerSms ? ` $${cfg.maxPricePerSms}/SMS` : ""}
                                </p>
                              )}
                              {cfg.steeringMode === "experienceBased" && (cfg.minDownloadSpeed || cfg.maxLatency || cfg.minSignalStrength) && (
                                <p className="text-blue-600 dark:text-blue-400">
                                  Min: {cfg.minDownloadSpeed ? `${cfg.minDownloadSpeed} Mbps` : ""}{cfg.maxLatency ? ` ≤${cfg.maxLatency}ms` : ""}{cfg.minSignalStrength ? ` ${cfg.minSignalStrength}% signal` : ""}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Roaming Countries */}
              <div className="bg-green-50 dark:bg-transparent dark:border dark:border-green-800 rounded-lg p-4">
                <h4 className="font-medium text-green-800 dark:text-green-200 mb-3 flex items-center gap-2">
                  <Globe className="w-4 h-4" />
                  Roaming Networks ({getRoamingCountriesDisplay().length})
                </h4>
                {enableRoaming ? (
                  <div className="space-y-3">
                    {/* Coverage Mode Indicator */}
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-green-700 dark:text-green-300">Coverage Mode:</span>
                      <Badge variant={roamingCoverage === 'allCountries' ? "default" : "outline"} className="text-xs">
                        {roamingCoverage === 'allCountries' ? 'All Supported Countries' : 'Specific Countries'}
                      </Badge>
                    </div>

                    {roamingCoverage === 'allCountries' ? (
                      <div className="bg-background rounded-lg p-3 border border-green-200 dark:border-green-800">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-sm font-medium text-green-800 dark:text-green-200">All Supported Countries</span>
                          <Badge variant="secondary" className="bg-green-100 text-green-800 dark:bg-transparent dark:text-green-300 dark:border-green-700">
                            {supportedCountries.length} countries
                          </Badge>
                        </div>
                        <p className="text-xs text-green-600 dark:text-green-400 mb-3">
                          This plan applies to all countries in the supported roaming list.
                        </p>
                        <ScrollArea className="h-24">
                          <div className="space-y-1">
                            {getRoamingCountriesDisplay().map((country: string, index: number) => (
                              <Badge key={index} variant="outline" className="mr-1 mb-1 text-xs">
                                {country}
                              </Badge>
                            ))}
                          </div>
                        </ScrollArea>
                      </div>
                    ) : (
                      <div className="bg-background rounded-lg p-3 border border-green-200 dark:border-green-800">
                        {getRoamingCountriesDisplay().length > 0 ? (
                          <>
                            <span className="text-sm font-medium text-green-800 dark:text-green-200 block mb-2">Selected Countries</span>
                            <ScrollArea className="h-24">
                              <div className="space-y-1">
                                {getRoamingCountriesDisplay().map((country: string, index: number) => (
                                  <Badge key={index} variant="outline" className="mr-1 mb-1 text-xs">
                                    {country}
                                  </Badge>
                                ))}
                              </div>
                            </ScrollArea>
                          </>
                        ) : (
                          <p className="text-sm text-muted-foreground italic">No specific countries selected</p>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground italic">Roaming disabled</p>
                )}
              </div>
            </div>

            {/* SIM Profile Assignment Section */}
            <div className="mt-6 bg-purple-50 dark:bg-transparent dark:border dark:border-purple-800 rounded-lg p-4 col-span-full">
              <h4 className="font-medium text-purple-800 dark:text-purple-200 mb-3 flex items-center gap-2">
                <Cpu className="w-4 h-4" />
                SIM Profile Assignment
              </h4>
              {autoAssignedSimProfile ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="default" className="bg-purple-600 text-sm">
                        {autoAssignedSimProfile.displayName || autoAssignedSimProfile.name}
                      </Badge>
                      <span className="text-xs text-purple-600 bg-purple-100 dark:bg-transparent dark:text-purple-300 dark:border dark:border-purple-700 px-2 py-1 rounded">
                        {autoAssignedSimProfile.mcc}/{autoAssignedSimProfile.mnc}
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowSimProfileModal(true)}
                      className="text-purple-700 border-purple-300 hover:bg-purple-100 dark:text-purple-300 dark:border-purple-700 dark:hover:bg-purple-950/40"
                    >
                      <Eye className="w-4 h-4 mr-1" />
                      View Details
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="bg-background rounded p-2 border border-purple-200 dark:border-purple-800">
                      <span className="text-muted-foreground block">Provider</span>
                      <span className="font-medium text-purple-800 dark:text-purple-200">{autoAssignedSimProfile.providerName || 'N/A'}</span>
                    </div>
                    <div className="bg-background rounded p-2 border border-purple-200 dark:border-purple-800">
                      <span className="text-muted-foreground block">Type</span>
                      <span className="font-medium text-purple-800 dark:text-purple-200 capitalize">{autoAssignedSimProfile.profileType || 'consumer'}</span>
                    </div>
                    <div className="bg-background rounded p-2 border border-purple-200 dark:border-purple-800">
                      <span className="text-muted-foreground block">Voice</span>
                      <Badge variant={autoAssignedSimProfile.voiceEnabled ? "default" : "secondary"} className="text-xs">
                        {autoAssignedSimProfile.voiceEnabled ? 'Enabled' : 'Disabled'}
                      </Badge>
                    </div>
                    <div className="bg-background rounded p-2 border border-purple-200 dark:border-purple-800">
                      <span className="text-muted-foreground block">Roaming</span>
                      <Badge variant={autoAssignedSimProfile.roamingEnabled ? "default" : "secondary"} className="text-xs">
                        {autoAssignedSimProfile.roamingEnabled ? 'Enabled' : 'Disabled'}
                      </Badge>
                    </div>
                  </div>
                  <p className="text-xs text-purple-600 dark:text-purple-300 italic">
                    {enableRoaming && voiceType !== "NoVoice" 
                      ? "Global roaming with voice → Global-1 (Vodafone)" 
                      : enableRoaming && voiceType === "NoVoice"
                      ? "Global data-only roaming → Global-2 (Telna)"
                      : (Array.isArray(selectedHomeCountry) ? selectedHomeCountry : [selectedHomeCountry]).includes("Mexico")
                      ? "Mexico home network → Dot-MX"
                      : "US home network → Dot-US"}
                  </p>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground italic">Loading SIM profiles...</p>
              )}
            </div>

            {/* OCS (Online Charging System) Configuration */}
            <div className="mt-6 bg-orange-50 dark:bg-transparent rounded-lg p-4 col-span-full border border-orange-200 dark:border-orange-800">
              <div className="flex items-center justify-between mb-3">
                <h4 className="font-medium text-orange-800 dark:text-orange-200 flex items-center gap-2">
                  <Zap className="w-4 h-4" />
                  OCS Configuration (Online Charging System)
                </h4>
                <FormField
                  control={form.control}
                  name="ocsEnabled"
                  render={({ field }) => (
                    <FormItem className="flex items-center gap-2">
                      <FormControl>
                        <Switch
                          checked={field.value || false}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <FormLabel className="text-sm font-medium text-orange-700 dark:text-orange-300">
                        {field.value ? 'Enabled' : 'Disabled'}
                      </FormLabel>
                    </FormItem>
                  )}
                />
              </div>
              
              {watchedValues.ocsEnabled && (
                <div className="space-y-4">
                  {/* Shared Wallet Configuration */}
                  <div className="bg-background rounded-lg p-3 border border-orange-200 dark:border-orange-800">
                    <div className="flex items-center justify-between mb-2">
                      <Label className="font-medium text-foreground flex items-center gap-2">
                        <DollarSign className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                        Shared Wallet
                      </Label>
                      <FormField
                        control={form.control}
                        name="ocsSharedWalletEnabled"
                        render={({ field }) => (
                          <FormItem className="flex items-center gap-2">
                            <FormControl>
                              <Switch
                                checked={field.value || false}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                    </div>
                    {watchedValues.ocsSharedWalletEnabled && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
                        <FormField
                          control={form.control}
                          name="ocsSharedWalletId"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-muted-foreground">Wallet ID</FormLabel>
                              <FormControl>
                                <Input 
                                  placeholder="e.g., WALLET-001" 
                                  {...field} 
                                  value={field.value || ''}
                                  className="h-8 text-sm"
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="ocsBalanceThreshold"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-muted-foreground">Balance Alert Threshold ($)</FormLabel>
                              <FormControl>
                                <Input 
                                  type="number"
                                  step="0.01"
                                  placeholder="10.00" 
                                  {...field} 
                                  value={field.value || ''}
                                  className="h-8 text-sm"
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      </div>
                    )}
                  </div>

                  {/* Rating & Quota */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormField
                      control={form.control}
                      name="ocsRatingGroup"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs text-muted-foreground">Rating Group</FormLabel>
                          <FormControl>
                            <Input 
                              placeholder="e.g., RG-DATA-PREPAID" 
                              {...field} 
                              value={field.value || ''}
                              className="h-8 text-sm"
                            />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="ocsQuotaManagement"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs text-muted-foreground">Quota Management</FormLabel>
                          <FormControl>
                            <select 
                              className="w-full h-8 text-sm border rounded-md px-2"
                              value={field.value || 'grant'}
                              onChange={(e) => field.onChange(e.target.value)}
                            >
                              <option value="grant">Grant Quota</option>
                              <option value="threshold">Threshold Based</option>
                              <option value="deny">Deny on Exhaustion</option>
                            </select>
                          </FormControl>
                        </FormItem>
                      )}
                    />
                  </div>

                  {/* Webhooks */}
                  <div className="bg-background rounded-lg p-3 border border-orange-200 dark:border-orange-800">
                    <Label className="font-medium text-foreground flex items-center gap-2 mb-3">
                      <Webhook className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                      Charging Event Webhooks
                    </Label>
                    <div className="grid gap-3">
                      <FormField
                        control={form.control}
                        name="ocsBalanceWebhookUrl"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-muted-foreground">Balance Alert Webhook</FormLabel>
                            <FormControl>
                              <Input 
                                placeholder="https://api.example.com/webhooks/balance" 
                                {...field} 
                                value={field.value || ''}
                                className="h-8 text-sm"
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="ocsTopUpWebhookUrl"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-muted-foreground">Top-Up Webhook</FormLabel>
                            <FormControl>
                              <Input 
                                placeholder="https://api.example.com/webhooks/topup" 
                                {...field} 
                                value={field.value || ''}
                                className="h-8 text-sm"
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="ocsDeductionWebhookUrl"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-muted-foreground">Deduction Webhook</FormLabel>
                            <FormControl>
                              <Input 
                                placeholder="https://api.example.com/webhooks/deduction" 
                                {...field} 
                                value={field.value || ''}
                                className="h-8 text-sm"
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* HSS (Home Subscriber Server) Configuration */}
            <div className="mt-6 bg-blue-50 dark:bg-transparent rounded-lg p-4 col-span-full border border-blue-200 dark:border-blue-800">
              <div className="flex items-center justify-between mb-3">
                <h4 className="font-medium text-blue-800 dark:text-blue-200 flex items-center gap-2">
                  <Network className="w-4 h-4" />
                  HSS Configuration (Home Subscriber Server)
                </h4>
                <FormField
                  control={form.control}
                  name="hssEnabled"
                  render={({ field }) => (
                    <FormItem className="flex items-center gap-2">
                      <FormControl>
                        <Switch
                          checked={field.value || false}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <FormLabel className="text-sm font-medium text-blue-700 dark:text-blue-300">
                        {field.value ? 'Enabled' : 'Disabled'}
                      </FormLabel>
                    </FormItem>
                  )}
                />
              </div>
              
              {watchedValues.hssEnabled && (
                <div className="space-y-4">
                  {/* APN Profile */}
                  <div className="bg-background rounded-lg p-3 border border-blue-200 dark:border-blue-800">
                    <Label className="font-medium text-foreground flex items-center gap-2 mb-3">
                      <Signal className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                      APN Profile
                    </Label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <FormField
                        control={form.control}
                        name="hssApnProfileId"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-muted-foreground">APN Profile ID</FormLabel>
                            <FormControl>
                              <Input 
                                placeholder="e.g., APN-DATA-01" 
                                {...field} 
                                value={field.value || ''}
                                className="h-8 text-sm"
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="hssApnName"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-muted-foreground">APN Name</FormLabel>
                            <FormControl>
                              <Input 
                                placeholder="e.g., internet.mvno.com" 
                                {...field} 
                                value={field.value || ''}
                                className="h-8 text-sm"
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                    </div>
                  </div>

                  {/* QoS Profile */}
                  <div className="bg-background rounded-lg p-3 border border-blue-200 dark:border-blue-800">
                    <Label className="font-medium text-foreground flex items-center gap-2 mb-3">
                      <Zap className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                      QoS & ARP Configuration
                    </Label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <FormField
                        control={form.control}
                        name="hssQciValue"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-muted-foreground">QCI Value</FormLabel>
                            <FormControl>
                              <select 
                                className="w-full h-8 text-sm border rounded-md px-2"
                                value={field.value || 9}
                                onChange={(e) => field.onChange(parseInt(e.target.value))}
                              >
                                {[1,2,3,4,5,6,7,8,9].map(qci => (
                                  <option key={qci} value={qci}>QCI {qci}</option>
                                ))}
                              </select>
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="hssArpPriority"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-muted-foreground">ARP Priority</FormLabel>
                            <FormControl>
                              <select 
                                className="w-full h-8 text-sm border rounded-md px-2"
                                value={field.value || 8}
                                onChange={(e) => field.onChange(parseInt(e.target.value))}
                              >
                                {[...Array(15)].map((_, i) => (
                                  <option key={i+1} value={i+1}>{i+1}</option>
                                ))}
                              </select>
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="hssArpPreemptionCapability"
                        render={({ field }) => (
                          <FormItem className="flex items-center gap-2">
                            <FormControl>
                              <Checkbox 
                                checked={field.value || false}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <FormLabel className="text-xs text-muted-foreground">Can Preempt</FormLabel>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="hssArpPreemptionVulnerability"
                        render={({ field }) => (
                          <FormItem className="flex items-center gap-2">
                            <FormControl>
                              <Checkbox 
                                checked={field.value !== false}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <FormLabel className="text-xs text-muted-foreground">Vulnerable</FormLabel>
                          </FormItem>
                        )}
                      />
                    </div>
                  </div>

                  {/* AMBR Settings */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormField
                      control={form.control}
                      name="hssAmbrUplink"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs text-muted-foreground">AMBR Uplink (Mbps)</FormLabel>
                          <FormControl>
                            <Input 
                              type="number"
                              placeholder="50" 
                              {...field} 
                              value={field.value || ''}
                              onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : undefined)}
                              className="h-8 text-sm"
                            />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="hssAmbrDownlink"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs text-muted-foreground">AMBR Downlink (Mbps)</FormLabel>
                          <FormControl>
                            <Input 
                              type="number"
                              placeholder="100" 
                              {...field} 
                              value={field.value || ''}
                              onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : undefined)}
                              className="h-8 text-sm"
                            />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                  </div>

                  {/* Network Access */}
                  <div className="bg-background rounded-lg p-3 border border-blue-200 dark:border-blue-800">
                    <Label className="font-medium text-foreground flex items-center gap-2 mb-3">
                      <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                      Network Access Control
                    </Label>
                    <div className="flex flex-wrap gap-4">
                      <FormField
                        control={form.control}
                        name="hssNetworkAccess3g"
                        render={({ field }) => (
                          <FormItem className="flex items-center gap-2">
                            <FormControl>
                              <Checkbox 
                                checked={field.value !== false}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <FormLabel className="text-sm font-medium">3G Access</FormLabel>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="hssNetworkAccess4g"
                        render={({ field }) => (
                          <FormItem className="flex items-center gap-2">
                            <FormControl>
                              <Checkbox 
                                checked={field.value !== false}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <FormLabel className="text-sm font-medium">4G/LTE Access</FormLabel>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="hssNetworkAccess5g"
                        render={({ field }) => (
                          <FormItem className="flex items-center gap-2">
                            <FormControl>
                              <Checkbox 
                                checked={field.value || false}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <FormLabel className="text-sm font-medium">5G Access</FormLabel>
                          </FormItem>
                        )}
                      />
                    </div>
                    <div className="mt-3">
                      <FormField
                        control={form.control}
                        name="hssRoamingRestriction"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-muted-foreground">Roaming Restriction</FormLabel>
                            <FormControl>
                              <select 
                                className="w-full h-8 text-sm border rounded-md px-2"
                                value={field.value || 'none'}
                                onChange={(e) => field.onChange(e.target.value)}
                              >
                                <option value="none">No Restriction</option>
                                <option value="national">National Only</option>
                                <option value="regional">Regional Only</option>
                              </select>
                            </FormControl>
                          </FormItem>
                        )}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Enhanced Step 2 Summary */}
        <Card data-testid="step-2-summary">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 bg-primary text-white rounded-full flex items-center justify-center">
                  <span className="text-sm font-medium">2</span>
                </div>
                <CardTitle className="text-lg text-primary flex items-center gap-2">
                  <Clock className="w-5 h-5" />
                  Type & Lifecycle Configuration
                </CardTitle>
              </div>
              <Button 
                variant="outline" 
                size="sm"
                type="button"
                aria-label="Edit type and lifecycle"
                onClick={() => onEditStep(2)}
                data-testid="button-edit-step-2"
              >
                <Edit className="w-4 h-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 text-sm">
              <div>
                <Label className="font-medium text-foreground">Plan Class:</Label>
                <p className="text-muted-foreground break-words">
                  {watchedValues.planClass}
                  {watchedValues.planClass === 'Add-on' && (
                    <span className="text-xs text-muted-foreground block mt-1">Recurring add-on service</span>
                  )}
                </p>
              </div>
              <div>
                <Label className="font-medium text-foreground">Supported Recurrence Types:</Label>
                <div className="flex flex-wrap gap-1 mt-1">
                  {watchedValues.supportedRecurrence && watchedValues.supportedRecurrence.length > 0 ? 
                    watchedValues.supportedRecurrence.map((type: string) => (
                      <Badge key={type} variant="outline" className="text-xs">
                        {type === 'OneTime' ? 'One-Time' : 'Recurring'}
                      </Badge>
                    )) : (
                      <span className="text-muted-foreground">Not configured</span>
                    )}
                </div>
                {watchedValues.supportedRecurrence?.includes('Recurring') && (
                  (watchedValues.fixedTermCycles > 0 || (watchedValues.fixedTermDuration && watchedValues.fixedTermDuration !== 'none')) && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      <span className="text-xs text-muted-foreground mr-1">Fixed Term:</span>
                      {watchedValues.fixedTermCycles > 0 && (
                        <Badge variant="outline" className="text-xs border-blue-200 text-blue-700 bg-blue-50 dark:bg-transparent dark:text-blue-300 dark:border-blue-800">
                          {watchedValues.fixedTermCycles} Cycles
                        </Badge>
                      )}
                      {watchedValues.fixedTermDuration && watchedValues.fixedTermDuration !== 'none' && (
                        <Badge variant="outline" className="text-xs border-blue-200 text-blue-700 bg-blue-50 dark:bg-transparent dark:text-blue-300 dark:border-blue-800">
                          {watchedValues.fixedTermDuration === '6_months' ? '6 Months' :
                           watchedValues.fixedTermDuration === '1_year' ? '1 Year' :
                           watchedValues.fixedTermDuration === '2_years' ? '2 Years' :
                           watchedValues.fixedTermDuration === '3_years' ? '3 Years' :
                           watchedValues.fixedTermDuration}
                        </Badge>
                      )}
                    </div>
                  )
                )}
              </div>

              <div>
                <Label className="font-medium text-foreground">Duration:</Label>
                <p className="text-muted-foreground break-words">
                  {watchedValues.duration === 'Custom' 
                    ? `${watchedValues.customDuration} seconds` 
                    : watchedValues.duration}
                </p>
              </div>
              <div>
                <Label className="font-medium text-foreground">Grace Period:</Label>
                <p className="text-muted-foreground break-words">
                  {watchedValues.gracePeriodType === 'Custom' 
                    ? `${watchedValues.customGracePeriod} seconds`
                    : watchedValues.gracePeriodType === 'NoGracePeriod'
                    ? 'No Grace Period'
                    : watchedValues.gracePeriodType}
                </p>
              </div>
            </div>

            {/* One-time Use Flag */}
            {watchedValues.oneTimeUseOnly && (
              <div className="bg-orange-50 dark:bg-transparent rounded-lg p-3 border border-orange-200 dark:border-orange-800">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                  <Label className="font-medium text-orange-800 dark:text-orange-200">One-Time Use Only</Label>
                </div>
                <p className="text-sm text-orange-700 dark:text-orange-300 mt-1">
                  Each line can only subscribe to this plan once
                </p>
              </div>
            )}

            {/* Webhook Configuration Summary */}
            <div className="bg-muted rounded-lg p-3">
              <Label className="font-medium text-foreground">Lifecycle Webhook:</Label>
              <p className="text-muted-foreground text-sm break-all">
                {watchedValues.webhookUrl || 'Not configured'}
              </p>
            </div>
          </CardContent>
        </Card>

        {/* New Step 3 - Dynamic Data Blocks System */}
        <Card data-testid="step-3-summary">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 bg-primary text-white rounded-full flex items-center justify-center">
                  <span className="text-sm font-medium">3</span>
                </div>
                <CardTitle className="text-lg text-primary flex items-center gap-2">
                  <Database className="w-5 h-5" />
                  Data Configuration & Network Services
                </CardTitle>
              </div>
              <Button 
                variant="outline" 
                size="sm"
                type="button"
                aria-label="Edit data configuration"
                onClick={() => onEditStep(3)}
                data-testid="button-edit-step-3"
              >
                <Edit className="w-4 h-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Dynamic Data Blocks */}
            <div className="space-y-4">
              <h4 className="font-medium text-foreground flex items-center gap-2">
                <Zap className="w-4 h-4 text-blue-600" />
                Data Entitlements ({dataBlocks.length})
              </h4>

              {dataBlocks.length > 0 ? (
                <div className="grid gap-4">
                  {dataBlocks.map((block: any, index: number) => (
                    <div key={index} className="bg-blue-50 dark:bg-transparent rounded-lg p-4 border border-blue-200 dark:border-blue-800">
                      <div className="flex items-center justify-between mb-3">
                        <h5 className="font-medium text-blue-800 dark:text-blue-200">
                          {block.label || `Entitlement ${index + 1}`}
                        </h5>
                        <div className="flex gap-2">
                          {block.appliesToHome && <Badge variant="outline" className="text-xs">Home</Badge>}
                          {block.appliesToRoam && <Badge variant="outline" className="text-xs">Roam</Badge>}
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 text-sm">
                        <div>
                          <Label className="font-medium text-foreground">Amount:</Label>
                          <p className="text-muted-foreground break-words">{block.amount} {block.unit}</p>
                        </div>
                        <div>
                          <Label className="font-medium text-foreground">Speed:</Label>
                          <p className="text-muted-foreground break-words">{block.speed}</p>
                        </div>
                        <div>
                          <Label className="font-medium text-foreground">QCI Priority:</Label>
                          <div className="flex items-center gap-1">
                            <Badge variant="outline" className={block.qciPriority === 8 ? "bg-purple-100 text-purple-800 dark:bg-transparent dark:text-purple-300 dark:border-purple-700" : "muted"}>
                              QCI {block.qciPriority || 9}
                            </Badge>
                            <span className="text-xs text-muted-foreground">
                              {block.qciPriority === 8 ? '(Premium)' : '(Default)'}
                            </span>
                          </div>
                        </div>
                        <div>
                          <Label className="font-medium text-foreground">Hotspot:</Label>
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge variant={block.enableHotspot ? "default" : "secondary"} className="text-xs">
                              {block.enableHotspot ? 'Enabled' : 'Disabled'}
                            </Badge>
                            {block.enableHotspot && block.hotspotPolicy && (
                              <span className="text-xs text-muted-foreground break-words">({block.hotspotPolicy})</span>
                            )}
                            {block.enableHotspot && block.limitVideoResolution && (
                              <Badge variant="outline" className="text-xs">480p Video</Badge>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-6 text-muted-foreground bg-muted rounded-lg">
                  <Database className="w-8 h-8 mx-auto mb-2 text-muted-foreground" />
                  <p>No data entitlements configured</p>
                </div>
              )}
            </div>

            <div className="bg-muted/50 rounded-lg p-4 border border-dashed">
              <h4 className="font-medium text-foreground mb-2 flex items-center gap-2">
                <Globe className="w-4 h-4 text-primary" />
                Brand captive portal policy
              </h4>
              <BrandPortalPolicySummary brandId={watchedValues.brandId} />
            </div>

            {/* Webhook Configuration List */}
            {webhooks.length > 0 && (
              <div className="bg-green-50 dark:bg-transparent dark:border dark:border-green-800 rounded-lg p-4">
                <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                  <Webhook className="w-4 h-4 text-green-600 dark:text-green-400" />
                  Webhook Configurations ({webhooks.length})
                </h4>
                <div className="space-y-2">
                  {webhooks.map((webhook: any, index: number) => (
                    <div key={index} className="bg-background rounded-lg p-3 border">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className="text-xs">
                            {webhook.eventType}
                          </Badge>
                          {webhook.eventSubtype && (
                            <Badge variant="outline" className="text-xsbg-muted">
                              {webhook.eventSubtype}
                            </Badge>
                          )}
                          <Badge variant={webhook.isActive ? "default" : "secondary"} className="text-xs">
                            {webhook.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground mt-1 break-all">{webhook.url}</p>
                      {webhook.description && (
                        <p className="text-xs text-muted-foreground mt-1">{webhook.description}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Complete Step 4 Details */}
        <Card data-testid="step-4-summary">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 bg-primary text-white rounded-full flex items-center justify-center">
                  <span className="text-sm font-medium">4</span>
                </div>
                <CardTitle className="text-lg text-primary flex items-center gap-2">
                  <Phone className="w-5 h-5" />
                  Voice & SMS Configuration
                </CardTitle>
              </div>
              <Button 
                variant="outline" 
                size="sm"
                type="button"
                aria-label="Edit voice and SMS"
                onClick={() => onEditStep(4)}
                data-testid="button-edit-step-4"
              >
                <Edit className="w-4 h-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="rounded-lg border bg-muted/30 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">Communications routing defaults & limits</h3>
                <Badge variant="outline">{communicationsPlan.defaults.enabled ? "Enabled by default" : "Disabled by default"}</Badge>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 text-sm">
                <div><span className="text-muted-foreground">Entitled channels: </span>{communicationsPlan.entitlements.join(", ") || "None"}</div>
                <div><span className="text-muted-foreground">Subscriber-editable: </span>{communicationsPlan.editable.join(", ") || "None"}</div>
                <div><span className="text-muted-foreground">AI entitlements: </span>{communicationsPlan.aiEntitlements.join(", ") || "None"}</div>
                <div><span className="text-muted-foreground">Voice hunt: </span>{communicationsPlan.defaults.voice.hunt.length} members · {communicationsPlan.defaults.voice.strategy} · max {communicationsPlan.defaults.voice.maxHops} hops</div>
                <div className="sm:col-span-2 break-words"><span className="text-muted-foreground">Voice forwarding: </span>{Object.entries(communicationsPlan.defaults.voice.forwarding).map(([key,value])=>`${key}: ${value||"—"}`).join(" · ")} · overflow {communicationsPlan.defaults.voice.overflow||"—"} · fallback {communicationsPlan.defaults.voice.fallback}</div>
                <div className="sm:col-span-2 break-words"><span className="text-muted-foreground">Ordered hunt members: </span>{communicationsPlan.defaults.voice.hunt.map((h,i)=>`${i+1}. ${h.destination} (${h.timeout}s)`).join(" · ")||"None"}</div>
                <div><span className="text-muted-foreground">SMS: </span>{[communicationsPlan.defaults.sms.inbound&&"inbound",communicationsPlan.defaults.sms.outbound&&"outbound"].filter(Boolean).join(", ")||"off"} · forward {communicationsPlan.defaults.sms.forwardTo||"—"} · delivery status {communicationsPlan.defaults.sms.deliveryStatus?"on":"off"}</div>
                <div><span className="text-muted-foreground">MMS: </span>{[communicationsPlan.defaults.mms.inbound&&"inbound",communicationsPlan.defaults.mms.outbound&&"outbound"].filter(Boolean).join(", ")||"off"} · forward {communicationsPlan.defaults.mms.forwardTo||"—"} · delivery status {communicationsPlan.defaults.mms.deliveryStatus?"on":"off"}</div>
                <div><span className="text-muted-foreground">MMS attachments: </span>{communicationsPlan.defaults.mms.attachmentTypes.join(", ")||"None"} · max {communicationsPlan.defaults.mms.maxAttachmentBytes.toLocaleString()} bytes</div>
                <div className="sm:col-span-2 break-words"><span className="text-muted-foreground">Business schedule: </span>{communicationsPlan.defaults.schedule.enabled ? `${communicationsPlan.defaults.schedule.days.map(d=>["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][d]).join(", ")} · ${communicationsPlan.defaults.schedule.start}–${communicationsPlan.defaults.schedule.end} (${communicationsPlan.defaults.schedule.timezone}) · holidays ${communicationsPlan.defaults.schedule.holidays.join(", ")||"none"}` : "Not applied"}</div>
                <div className="sm:col-span-2 break-words"><span className="text-muted-foreground">Restrictions: </span>fixed {communicationsPlan.defaults.restrictions.fixedNumber||"none"} · approved {communicationsPlan.defaults.restrictions.approved.join(", ")||"any (subject to other restrictions)"} · blocked {communicationsPlan.defaults.restrictions.blocked.join(", ")||"none"} · channels {communicationsPlan.defaults.restrictions.channels.join(", ")} · directions {communicationsPlan.defaults.restrictions.directions.join(", ")} · international denied {communicationsPlan.defaults.restrictions.denyInternational?"yes":"no"} · premium denied {communicationsPlan.defaults.restrictions.denyPremium?"yes":"no"}</div>
                <div className="sm:col-span-2 break-words"><span className="text-muted-foreground">Restriction time window: </span>{communicationsPlan.defaults.restrictions.window.enabled?`${communicationsPlan.defaults.restrictions.window.days.map(d=>["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][d]).join(", ")} · ${communicationsPlan.defaults.restrictions.window.start}–${communicationsPlan.defaults.restrictions.window.end} (${communicationsPlan.defaults.restrictions.window.timezone}) · holidays ${communicationsPlan.defaults.restrictions.window.holidays.join(", ")||"none"}`:"Not applied"}</div>
                <div className="sm:col-span-2 break-words"><span className="text-muted-foreground">AI: </span>uses {communicationsPlan.defaults.ai.uses.join(", ")||"none"} · consent {communicationsPlan.defaults.ai.processingConsent?"yes":"no"} · provider processing {communicationsPlan.defaults.ai.providerProcessing?"yes":"no"} · outbound authorization {communicationsPlan.defaults.ai.outboundAuthorization?"yes":"no"}</div>
                <div className="sm:col-span-2 break-words"><span className="text-muted-foreground">Compliance: </span>{communicationsPlan.defaults.compliance.template} (review-required, not certification) · disclosure {communicationsPlan.defaults.compliance.disclosure?"yes":"no"} · recording {communicationsPlan.defaults.compliance.recording?"yes":"no"} · redaction {communicationsPlan.defaults.compliance.redaction?"yes":"no"} · retention {communicationsPlan.defaults.compliance.retentionDays} days · information barrier {communicationsPlan.defaults.compliance.informationBarrier?"yes":"no"} · escalation {communicationsPlan.defaults.compliance.escalation?"yes":"no"} · jurisdiction review {communicationsPlan.defaults.compliance.jurisdictionReview?"yes":"no"}</div>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-6">
              {/* Voice Configuration */}
              <div className="bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-4">
                <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                  <Phone className="w-4 h-4" />
                  Voice Calling
                </h4>
                <div className="space-y-3 text-sm">
                  <div>
                    <Label className="font-medium text-foreground">Service Type:</Label>
                    <p className="text-muted-foreground break-words">{voiceType || 'Not configured'}</p>
                  </div>

                  {voiceType === 'Custom' && (
                    <>
                      <div>
                        <Label className="font-medium text-foreground">Allowance:</Label>
                        <p className="text-muted-foreground break-words">
                          {watchedValues.markVoiceUnlimited ? 'Unlimited' : `${watchedValues.voiceMinutes || 0} minutes`}
                        </p>
                      </div>

                      <div>
                        <Label className="font-medium text-foreground">Overage Rate:</Label>
                        <p className="text-muted-foreground break-words">${watchedValues.voiceOverageRate || 0} per minute</p>
                      </div>

                      {/* FUP Thresholds and Actions */}
                      {watchedValues.voiceFupThreshold && (
                        <div className="bg-yellow-100 dark:bg-transparent rounded-lg p-3 border border-yellow-200 dark:border-yellow-800">
                          <Label className="font-medium text-yellow-800 dark:text-yellow-200">Fair Usage Policy:</Label>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1 text-xs">
                            <div>
                              <span className="text-yellow-700 dark:text-yellow-300">Threshold:</span>
                              <p className="text-yellow-800 dark:text-yellow-200 font-medium break-words">{watchedValues.voiceFupThreshold} minutes</p>
                            </div>
                            <div>
                              <span className="text-yellow-700 dark:text-yellow-300">Action:</span>
                              <p className="text-yellow-800 dark:text-yellow-200 font-medium break-words">{watchedValues.voiceFupAction || 'Not set'}</p>
                            </div>
                          </div>
                          {watchedValues.voiceApplyRateInRoaming && (
                            <p className="text-xs text-yellow-700 dark:text-yellow-300 mt-1">✓ Applies rate in roaming</p>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* SMS Configuration */}
              <div className="bg-green-50 dark:bg-transparent dark:border dark:border-green-800 rounded-lg p-4">
                <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                  <MessageSquare className="w-4 h-4" />
                  SMS Messaging
                </h4>
                <div className="space-y-3 text-sm">
                  <div>
                    <Label className="font-medium text-foreground">Service Type:</Label>
                    <p className="text-muted-foreground">{smsType || 'Not configured'}</p>
                  </div>

                  {smsType === 'Custom' && (
                    <>
                      <div>
                        <Label className="font-medium text-foreground">Allowance:</Label>
                        <p className="text-muted-foreground">
                          {watchedValues.markSmsUnlimited ? 'Unlimited' : `${watchedValues.smsCount || 0} messages`}
                        </p>
                      </div>

                      <div>
                        <Label className="font-medium text-foreground">Overage Rate:</Label>
                        <p className="text-muted-foreground">${watchedValues.smsOverageRate || 0} per message</p>
                      </div>

                      {/* SMS FUP if configured */}
                      {watchedValues.smsFupThreshold && (
                        <div className="bg-yellow-100 dark:bg-transparent rounded-lg p-3 border border-yellow-200 dark:border-yellow-800">
                          <Label className="font-medium text-yellow-800 dark:text-yellow-200">Fair Usage Policy:</Label>
                          <div className="grid grid-cols-2 gap-2 mt-1 text-xs">
                            <div>
                              <span className="text-yellow-700 dark:text-yellow-300">Threshold:</span>
                              <p className="text-yellow-800 dark:text-yellow-200 font-medium">{watchedValues.smsFupThreshold} messages</p>
                            </div>
                            <div>
                              <span className="text-yellow-700 dark:text-yellow-300">Action:</span>
                              <p className="text-yellow-800 dark:text-yellow-200 font-medium">{watchedValues.smsFupAction || 'Not set'}</p>
                            </div>
                          </div>
                          {watchedValues.smsApplyRateInRoaming && (
                            <p className="text-xs text-yellow-700 dark:text-yellow-300 mt-1">✓ Applies rate in roaming</p>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Voicemail Configuration */}
            {watchedValues.enableVoicemail && (
              <div className="bg-purple-50 dark:bg-transparent dark:border dark:border-purple-800 rounded-lg p-4">
                <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                  <Phone className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  Voicemail Service
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-sm">
                  <div>
                    <Label className="font-medium text-foreground">Storage Duration:</Label>
                    <p className="text-muted-foreground break-words">
                      {watchedValues.voicemailStorageDuration ? `${watchedValues.voicemailStorageDuration} days` : 'Not set'}
                    </p>
                  </div>
                  <div>
                    <Label className="font-medium text-foreground">Max Message Duration:</Label>
                    <p className="text-muted-foreground break-words">
                      {watchedValues.voicemailMaxDuration ? `${watchedValues.voicemailMaxDuration} seconds` : 'Not set'}
                    </p>
                  </div>
                </div>

                <div className="mt-3 bg-background rounded-lg p-3 border">
                  <Label className="font-medium text-foreground mb-2 block">Features:</Label>
                  <div className="space-y-1 text-xs">
                    {watchedValues.voicemailTranscription && (
                      <div className="flex items-center gap-1">
                        <Check className="w-3 h-3 text-green-600" />
                        <span>Voicemail transcription enabled</span>
                      </div>
                    )}
                    {watchedValues.voicemailNotification && (
                      <div className="flex items-center gap-1">
                        <Check className="w-3 h-3 text-green-600" />
                        <span>SMS notification on new voicemail</span>
                      </div>
                    )}
                    {watchedValues.voicemailApplyInRoaming && (
                      <div className="flex items-center gap-1">
                        <Check className="w-3 h-3 text-green-600" />
                        <span>Enabled in roaming</span>
                      </div>
                    )}
                    {!watchedValues.voicemailTranscription && !watchedValues.voicemailNotification && !watchedValues.voicemailApplyInRoaming && (
                      <span className="text-muted-foreground">No additional features enabled</span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Complete IDD Configuration */}
            {enableIdd && (
              <div className="bg-orange-50 dark:bg-transparent dark:border dark:border-orange-800 rounded-lg p-4">
                <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                  <Globe className="w-4 h-4" />
                  International Calling (IDD) - Complete Configuration
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4 text-sm">
                  <div>
                    <Label className="font-medium text-foreground">Zone:</Label>
                    <p className="text-muted-foreground break-words">{watchedValues.iddZones?.[0]?.zone || 'Not configured'}</p>
                  </div>
                  <div>
                    <Label className="font-medium text-foreground">Base Rate:</Label>
                    <p className="text-muted-foreground break-words">${watchedValues.iddRate || 0} per minute</p>
                  </div>
                  <div className="sm:col-span-2 lg:col-span-1">
                    <Label className="font-medium text-foreground">Included Minutes:</Label>
                    <p className="text-muted-foreground break-words">{watchedValues.iddMinutes || 0} minutes</p>
                  </div>
                </div>

                {/* Overage Policies */}
                <div className="mt-4 bg-background rounded-lg p-3 border">
                  <Label className="font-medium text-foreground">Overage Policy:</Label>
                  <div className="mt-2">
                    {watchedValues.iddOveragePolicy === 'charge' ? (
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="bg-red-100 text-red-800 dark:bg-transparent dark:text-red-300 dark:border-red-700">Charge Overage</Badge>
                        <span className="text-sm text-muted-foreground">
                          ${watchedValues.iddOverageRate || 0} per minute
                        </span>
                      </div>
                    ) : watchedValues.iddOveragePolicy === 'deny' ? (
                      <div className="space-y-2">
                        <Badge variant="outline" className="bg-yellow-100 text-yellow-800 dark:bg-transparent dark:text-yellow-300 dark:border-yellow-700">Deny & Notify</Badge>
                        <div className="flex gap-2 text-xs">
                          {watchedValues.iddDenyNotifyIvr && <Badge variant="outline">IVR Notification</Badge>}
                          {watchedValues.iddDenyNotifySms && <Badge variant="outline">SMS Notification</Badge>}
                        </div>
                      </div>
                    ) : (
                      <span className="text-muted-foreground">No overage policy set</span>
                    )}
                  </div>
                </div>

                {/* IDD Routing Configuration */}
                <div className="mt-4 bg-background rounded-lg p-3 border">
                  <Label className="font-medium text-foreground">Routing Configuration:</Label>
                  <div className="mt-2 space-y-1 text-xs">
                    {watchedValues.iddFromHomeCountry && (
                      <div className="flex items-center gap-1">
                        <Check className="w-3 h-3 text-green-600" />
                        <span>Allow international calls from home country</span>
                      </div>
                    )}
                    {watchedValues.iddViaHomeWhileRoaming && (
                      <div className="flex items-center gap-1">
                        <Check className="w-3 h-3 text-green-600" />
                        <span>Route all calls via home country while roaming</span>
                      </div>
                    )}
                    {!watchedValues.iddFromHomeCountry && !watchedValues.iddViaHomeWhileRoaming && (
                      <span className="text-muted-foreground">No routing options configured</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Enhanced Step 5 Pricing */}
        <Card data-testid="step-5-summary">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 bg-primary text-white rounded-full flex items-center justify-center">
                  <span className="text-sm font-medium">5</span>
                </div>
                <CardTitle className="text-lg text-primary flex items-center gap-2">
                  <DollarSign className="w-5 h-5" />
                  Pricing & Distribution
                </CardTitle>
              </div>
              <Button 
                variant="outline" 
                size="sm"
                type="button"
                aria-label="Edit pricing and distribution"
                onClick={() => onEditStep(5)}
                data-testid="button-edit-step-5"
              >
                <Edit className="w-4 h-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-6">
              {/* Pricing Details */}
              <div className="space-y-4">
                <div className="bg-green-50 dark:bg-transparent dark:border dark:border-green-800 rounded-lg p-4 min-h-[140px] flex flex-col justify-between">
                  <div>
                    <Label className="font-medium text-foreground">Base Pricing:</Label>
                    <p className="text-2xl sm:text-3xl font-bold text-foreground mt-1 break-words">
                      ${watchedValues.price || 0}
                      <span className="text-sm font-normal text-muted-foreground">/{watchedValues.duration || 'month'}</span>
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground break-words">
                    Currency: {watchedValues.currency || 'USD'} (Tax not included)
                  </p>
                </div>

                {/* Promotional Pricing */}
                {promotion && promotion !== 'none' && (
                  <div className="bg-purple-50 dark:bg-transparent rounded-lg p-4 border border-purple-200 dark:border-purple-800">
                    <h4 className="font-medium text-purple-800 dark:text-purple-200 mb-2 flex items-center gap-2">
                      <Sparkles className="w-4 h-4" />
                      Promotional Pricing
                    </h4>
                    <div className="flex items-center gap-2">
                      <Badge variant="default" className="bg-purple-600">
                        {getPromotionDisplay()}
                      </Badge>
                      <span className="text-sm text-purple-700 dark:text-purple-300">(One-time per line)</span>
                    </div>
                  </div>
                )}

                {/* Tax Allocation Summary */}
                <Card data-testid="tax-allocation-summary">
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <CardTitle className="text-lg text-primary flex items-center gap-2">
                        <DollarSign className="w-5 h-5" />
                        Tax Allocation
                      </CardTitle>
                      <Button 
                        variant="outline" 
                        size="sm"
                        type="button"
                        aria-label="Edit tax allocation"
                        onClick={() => onEditStep(5)}
                      >
                        <Edit className="w-4 h-4" />
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 text-sm">
                      <div>
                        <span className="text-muted-foreground block mb-1">Data:</span>
                        <span className="font-medium">{watchedValues.dataTaxPercent || 0}%</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block mb-1">Access:</span>
                        <span className="font-medium">{watchedValues.accessTaxPercent || 0}%</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block mb-1">Voice:</span>
                        <span className="font-medium">{watchedValues.voiceTaxPercent || 0}%</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block mb-1">SMS:</span>
                        <span className="font-medium">{watchedValues.smsTaxPercent || 0}%</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block mb-1">ILD:</span>
                        <span className="font-medium">{watchedValues.iddTaxPercent || 0}%</span>
                      </div>
                    </div>
                    <div className="mt-4 pt-4 border-t flex items-center justify-between">
                      <span className="text-muted-foreground">Telecom taxes included:</span>
                      <Badge variant={watchedValues.telecomTaxesIncluded ? "default" : "secondary"}>
                        {watchedValues.telecomTaxesIncluded ? 'Yes' : 'No'}
                      </Badge>
                    </div>
                    {/* Tax Estimation Summary */}
                    {!watchedValues.telecomTaxesIncluded && watchedValues.taxEstimationState && (
                      <TaxEstimationSummary 
                        state={watchedValues.taxEstimationState}
                        price={parseFloat(watchedValues.price) || 0}
                        dataArpuPercent={watchedValues.dataArpuPercent ?? 40}
                        accessArpuPercent={watchedValues.accessArpuPercent ?? 30}
                        voiceArpuPercent={watchedValues.voiceArpuPercent ?? 15}
                        ildVoiceArpuPercent={watchedValues.ildVoiceArpuPercent ?? 5}
                        smsArpuPercent={watchedValues.smsArpuPercent ?? 10}
                      />
                    )}
                  </CardContent>
                </Card>
              </div>

              {/* Distribution Channels */}
              <div className="space-y-4">
                <div className="bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-4 min-h-[140px] flex flex-col">
                  <h4 className="font-medium text-foreground mb-3 flex items-center gap-2">
                    <Users className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    Distribution Channels ({channels.length})
                  </h4>
                  {channels.length > 0 ? (
                    <div className="space-y-2 flex-grow">
                      {channels.map((channel: string, index: number) => (
                        <div key={index} className="flex items-center gap-2">
                          <Check className="w-4 h-4 text-green-500" />
                          <span className="text-sm text-foreground">{getChannelDisplay(channel)}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground italic">No distribution channels selected</p>
                  )}
                </div>

                {/* Complete Billing Configuration */}
                <div className="bg-yellow-50 dark:bg-transparent dark:border dark:border-yellow-800 rounded-lg p-4 min-h-[140px] flex flex-col justify-between">
                  <h4 className="font-medium text-foreground mb-3">Billing Configuration</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <div>
                      <Label className="font-medium text-foreground">Bill-on:</Label>
                      <p className="text-muted-foreground break-words">{watchedValues.billOn || 'Not configured'}</p>
                    </div>
                    <div>
                      <Label className="font-medium text-foreground">Bill-to:</Label>
                      <p className="text-muted-foreground break-words">{watchedValues.billTo || 'Not configured'}</p>
                    </div>
                  </div>
                </div>
              </div>

              {/* KYC Configuration Summary */}
              {watchedValues.kycRequired && (
                <div className="bg-orange-50 dark:bg-transparent rounded-lg p-4 mt-4 border border-orange-200 dark:border-orange-800">
                  <h4 className="font-medium text-orange-800 dark:text-orange-200 mb-3 flex items-center gap-2">
                    <Shield className="w-4 h-4" />
                    KYC Requirements
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                      <span className="text-sm text-orange-700 dark:text-orange-300">KYC Required</span>
                    </div>
                    {watchedValues.kycRealNameRequired && (
                      <div className="flex items-center gap-2">
                        <Check className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                        <span className="text-sm text-orange-700 dark:text-orange-300">Real Name</span>
                      </div>
                    )}
                    {watchedValues.kycVerifiedIdRequired && (
                      <div className="flex items-center gap-2">
                        <Check className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                        <span className="text-sm text-orange-700 dark:text-orange-300">Verified ID (CURP)</span>
                      </div>
                    )}
                    {watchedValues.kycVerifiedAddressRequired && (
                      <div className="flex items-center gap-2">
                        <Check className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                        <span className="text-sm text-orange-700 dark:text-orange-300">Verified Address</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Enhanced AI Assistant Section */}
        {!subscriberMode && (
        <Card data-testid="ai-assistant-summary">
          <CardHeader>
            <CardTitle className="text-lg text-purple-600 flex items-center gap-2">
              <Sparkles className="w-5 h-5" />
              AI Plan Analyzer - Comprehensive Analysis
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Get an AI-powered analysis of your complete plan configuration including all advanced features, 
                pricing strategy, regulatory compliance, and operational recommendations.
              </p>
              <Button
                onClick={handleCFOEstimate}
                disabled={isGeneratingEstimate}
                className="flex items-center gap-2"
                data-testid="button-ai-analysis"
              >
                <Sparkles className="w-4 h-4" />
                {isGeneratingEstimate ? 'Analyzing...' : 'Generate Analysis'}
              </Button>
            </div>

            {cfoEstimate && (
              <div className="mt-6 space-y-6 border rounded-lg p-6 bg-blue-50/50 dark:bg-transparent dark:border-blue-800">
                <div className="flex items-center gap-2 mb-2">
                  <Badge variant="outline" className="bg-blue-100 text-blue-700 dark:bg-transparent dark:text-blue-300 dark:border-blue-700">AI Profitability Analysis</Badge>
                  <span className="text-xs text-muted-foreground italic">Saved to Plan Records</span>
                </div>

                {/* Overall Evaluation */}
                {cfoEstimate.overallEvaluation && (
                  <div className="bg-background/80 border border-blue-100 dark:border-blue-800 rounded-lg p-4 shadow-sm">
                    <h4 className="font-semibold text-blue-900 dark:text-blue-200 mb-2 flex items-center gap-2 text-sm">
                      <Sparkles className="w-4 h-4 text-purple-500" />
                      Executive Summary
                    </h4>
                    <p className="text-sm text-foreground leading-relaxed italic">
                      "{cfoEstimate.overallEvaluation}"
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="bg-background p-3 rounded border shadow-sm">
                    <Label className="text-[10px] uppercase text-muted-foreground font-bold">Estimated Voice ARPU</Label>
                    <p className="text-lg font-semibold text-foreground">${cfoEstimate.estimatedVoiceARPU}</p>
                  </div>
                  <div className="bg-background p-3 rounded border shadow-sm">
                    <Label className="text-[10px] uppercase text-muted-foreground font-bold">Estimated Text ARPU</Label>
                    <p className="text-lg font-semibold text-foreground">${cfoEstimate.estimatedTextARPU}</p>
                  </div>
                  <div className="bg-background p-3 rounded border shadow-sm">
                    <Label className="text-[10px] uppercase text-muted-foreground font-bold">Estimated Data ARPU</Label>
                    <p className="text-lg font-semibold text-foreground">${cfoEstimate.estimatedDataARPU}</p>
                  </div>
                </div>

                <div className="bg-background p-4 rounded border shadow-sm">
                  <Label className="text-[10px] uppercase text-muted-foreground font-bold">Total ARPU Projection</Label>
                  <p className="text-3xl font-bold text-green-600">${cfoEstimate.totalARPU}</p>
                  <div className="flex gap-4 mt-3 text-xs font-medium">
                    <span className="flex items-center gap-1 text-blue-600">
                      <Home className="w-3 h-3" /> Home: {cfoEstimate.homeNetworkPortion}
                    </span>
                    <span className="flex items-center gap-1 text-indigo-600">
                      <Network className="w-3 h-3" /> Roaming: {cfoEstimate.roamingNetworkPortion}
                    </span>
                  </div>
                </div>

                {/* KPI Analysis & Market Context */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {cfoEstimate.kpiAnalysis && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-2">
                        <Zap className="w-3 h-3 text-amber-500" />
                        KPI Analysis
                      </h4>
                      <div className="bg-background/60 border rounded-lg p-3 text-sm text-muted-foreground leading-relaxed">
                        {cfoEstimate.kpiAnalysis}
                      </div>
                    </div>
                  )}
                  {cfoEstimate.contextualInsights && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-2">
                        <Globe className="w-3 h-3 text-blue-500" />
                        Market Context
                      </h4>
                      <div className="bg-background/60 border rounded-lg p-3 text-sm text-muted-foreground leading-relaxed">
                        {cfoEstimate.contextualInsights}
                      </div>
                    </div>
                  )}
                </div>

                {/* Configuration Gaps */}
                {cfoEstimate.missedConfigurations && cfoEstimate.missedConfigurations.length > 0 && (
                  <div className="bg-amber-50/80 dark:bg-transparent border border-amber-200 dark:border-amber-800 rounded-lg p-4">
                    <h4 className="text-sm font-bold text-amber-900 dark:text-amber-200 mb-3 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      Optimization Recommendations
                    </h4>
                    <div className="space-y-3">
                      {cfoEstimate.missedConfigurations.map((gap: any, idx: number) => (
                        <div key={idx} className="flex gap-3">
                          <div className="mt-1">
                            <div className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                          </div>
                          <div>
                            <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">{gap.item}</p>
                            <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5 leading-relaxed">{gap.explanation}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2 text-[10px] text-muted-foreground mt-2 italic">
                  <Info className="w-3 h-3" />
                  <span>Methodology: {cfoEstimate.analysis}</span>
                </div>
              </div>
            )}

            {cfoEstimateError && (
              <Alert variant="destructive" className="mt-4">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{cfoEstimateError}</AlertDescription>
              </Alert>
            )}
          </CardContent>
          <Dialog open={cfoEstimateModal} onOpenChange={setCFOEstimateModal}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-purple-600" />
                  CFO Profitability Analysis
                </DialogTitle>
                <DialogDescription>
                  AI-driven financial projection for {watchedValues.name || 'Unnamed Plan'}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                {isGeneratingEstimate && (
                  <div className="flex flex-col items-center justify-center py-12 space-y-4">
                    <div className="relative">
                      <Sparkles className="w-12 h-12 text-purple-500 animate-pulse" />
                      <div className="absolute inset-0 w-12 h-12 bg-purple-200 rounded-full animate-ping opacity-25" />
                    </div>
                    <div className="text-center">
                      <p className="text-lg font-medium text-foreground">Calculating Profitability...</p>
                      <p className="text-sm text-muted-foreground">Our CFO agent is analyzing usage patterns and network costs.</p>
                    </div>
                  </div>
                )}
                {cfoEstimate && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="bg-blue-50 dark:bg-transparent p-4 rounded-lg border border-blue-100 dark:border-blue-800">
                        <Label className="text-[10px] uppercase text-blue-600 dark:text-blue-400 font-bold tracking-wider">Voice ARPU</Label>
                        <p className="text-xl font-bold text-blue-900 dark:text-blue-200">${cfoEstimate.estimatedVoiceARPU}</p>
                      </div>
                      <div className="bg-indigo-50 dark:bg-transparent p-4 rounded-lg border border-indigo-100 dark:border-indigo-800">
                        <Label className="text-[10px] uppercase text-indigo-600 dark:text-indigo-400 font-bold tracking-wider">SMS ARPU</Label>
                        <p className="text-xl font-bold text-indigo-900 dark:text-indigo-200">${cfoEstimate.estimatedTextARPU}</p>
                      </div>
                      <div className="bg-emerald-50 dark:bg-transparent p-4 rounded-lg border border-emerald-100 dark:border-emerald-800">
                        <Label className="text-[10px] uppercase text-emerald-600 dark:text-emerald-400 font-bold tracking-wider">Data ARPU</Label>
                        <p className="text-xl font-bold text-emerald-900 dark:text-emerald-200">${cfoEstimate.estimatedDataARPU}</p>
                      </div>
                    </div>
                    <Card className="bg-background border-2 border-primary/10">
                      <CardContent className="p-6">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                          <div>
                            <Label className="text-sm text-muted-foreground font-medium">Total Projected ARPU</Label>
                            <p className="text-4xl font-black text-primary">${cfoEstimate.totalARPU}</p>
                          </div>
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <div className="w-3 h-3 rounded-full bg-blue-500" />
                              <span className="text-sm text-muted-foreground font-medium">Home: {cfoEstimate.homeNetworkPortion}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <div className="w-3 h-3 rounded-full bg-purple-500" />
                              <span className="text-sm text-muted-foreground font-medium">Roaming: {cfoEstimate.roamingNetworkPortion}</span>
                            </div>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                    <div className="bg-muted rounded-lg p-5 border border-border">
                      <div className="flex items-center gap-2 mb-3">
                        <FileText className="w-4 h-4 text-muted-foreground" />
                        <Label className="text-sm font-bold text-foreground">Analysis Methodology</Label>
                      </div>
                      <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">
                        {cfoEstimate.analysis}
                      </p>
                    </div>
                  </div>
                )}
                {cfoEstimateError && (
                  <Alert variant="destructive">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertDescription>
                      {cfoEstimateError}
                      <Button 
                        variant="link" 
                        size="sm" 
                        className="pl-1 h-auto py-0 underline"
                        onClick={generateCFOEstimate}
                      >
                        Try again
                      </Button>
                    </AlertDescription>
                  </Alert>
                )}
              </div>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setCFOEstimateModal(false)}
                  className="w-full sm:w-auto"
                >
                  Close
                </Button>
                <Button
                  onClick={generateCFOEstimate}
                  disabled={isGeneratingEstimate}
                  className="w-full sm:w-auto"
                >
                  {isGeneratingEstimate ? (
                    <>
                      <RotateCcw className="w-4 h-4 mr-2 animate-spin" />
                      Processing...
                    </>
                  ) : (
                    <>
                      <RotateCcw className="w-4 h-4 mr-2" />
                      Re-run Analysis
                    </>
                  )}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </Card>
        )}
      </div>

      {/* Deployment Section */}
      {!subscriberMode && (
      <Card className="border-2 border-primary/20">
        <CardHeader>
          <CardTitle className="text-xl text-primary flex items-center gap-2">
            <Rocket className="w-6 h-6" />
            Deploy Configuration
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-6">
            <div className="bg-muted border border-border rounded-lg p-4">
              <div className="flex items-start gap-4">
                <div className="p-2 bg-blue-100 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg">
                  <Users className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                </div>
                <div className="flex-1">
                  <h4 className="font-semibold text-foreground">Impacted Customers</h4>
                  <div className="flex items-center gap-3 mt-2">
                    <span className="text-3xl font-bold text-foreground">{impactedCustomerCount.toLocaleString()}</span>
                    <Badge variant="outline" className="text-green-700 border-green-300 bg-green-50 dark:bg-transparent dark:text-green-300 dark:border-green-700">active</Badge>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowImpactedDetails(true)}
                    className="text-sm text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:underline mt-2 inline-flex items-center gap-1"
                  >
                    Click for details
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>

            <div className="mb-4">
              <Label className="text-base font-medium mb-4 block">Deployment Options</Label>
              <FormField
                control={form.control}
                name="deploymentType"
                render={({ field }: { field: any }) => (
                  <FormItem>
                    <FormControl>
                      <RadioGroup
                        onValueChange={field.onChange}
                        value={field.value}
                        className="space-y-3"
                      >
                        {DEPLOYMENT_OPTIONS.map((option) => (
                          <div key={option.value} className="flex items-start space-x-3 p-4 border rounded-lg">
                            <RadioGroupItem 
                              value={option.value} 
                              id={option.value} 
                              className="mt-1"
                              data-testid={`radio-deployment-${option.value}`}
                            />
                            <div className="space-y-1 leading-none flex-1">
                              <Label 
                                htmlFor={option.value} 
                                className="font-medium cursor-pointer"
                              >
                                {option.label}
                              </Label>
                              <p className="text-sm text-muted-foreground">
                                {option.description}
                              </p>
                            </div>
                          </div>
                        ))}
                      </RadioGroup>
                    </FormControl>
                  </FormItem>
                )}
              />
            </div>

            {/* Device Management Integration */}
            <div className="bg-red-50/50 dark:bg-transparent border border-red-200 dark:border-red-800 rounded-lg p-4">
              <div className="flex items-start gap-4">
                <div className="p-2 bg-red-100 dark:bg-transparent dark:border dark:border-red-800 rounded-lg">
                  <Ban className="w-5 h-5 text-red-600 dark:text-red-400" />
                </div>
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="font-semibold text-red-900 dark:text-red-200">Apply Device Management</h4>
                      <p className="text-sm text-red-700 dark:text-red-300 mt-1">
                        Block blacklisted devices (IMEI) from activating with this plan. 
                        Hourly network audits will automatically disconnect unauthorized devices.
                      </p>
                    </div>
                    <FormField
                      control={form.control}
                      name="applyDeviceManagement"
                      render={({ field }: { field: any }) => (
                        <FormItem>
                          <FormControl>
                            <Switch
                              checked={field.value}
                              onCheckedChange={field.onChange}
                              data-testid="switch-device-management"
                            />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                  </div>
                  {watchedValues.applyDeviceManagement && (
                    <div className="mt-3 p-3 bg-background rounded border border-red-100 dark:border-red-800">
                      <div className="flex items-center gap-2 text-xs text-red-800 dark:text-red-200">
                        <Shield className="w-3 h-3" />
                        <span>Devices on the IMEI blacklist will be blocked from network activation</span>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-red-800 dark:text-red-200 mt-1">
                        <Clock className="w-3 h-3" />
                        <span>Active sessions will be audited hourly and disconnected if IMEI is blacklisted</span>
                      </div>
                      <Link href="/admin/device-management" className="inline-flex items-center gap-1 text-xs text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 mt-2 underline">
                        Manage Device Blacklist
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {deploymentType === "Scheduled" && (
              <div className="bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-4">
                <Label className="font-medium text-blue-800 dark:text-blue-200 mb-2 block">Schedule Deployment</Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="scheduledDate"
                    render={({ field }: { field: any }) => (
                      <FormItem>
                        <FormLabel className="text-sm">Date</FormLabel>
                        <FormControl>
                          <Input 
                            type="date" 
                            {...field} 
                            data-testid="input-scheduled-date"
                          />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="scheduledTime"
                    render={({ field }: { field: any }) => (
                      <FormItem>
                        <FormLabel className="text-sm">Time</FormLabel>
                        <FormControl>
                          <Input 
                            type="time" 
                            {...field} 
                            data-testid="input-scheduled-time"
                          />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </div>
              </div>
            )}

            {/* Renewal Policy Checkbox */}
            <div className="flex items-start space-x-3 p-4 border rounded-lg bg-blue-50/30 dark:bg-transparent dark:border-blue-800">
              <Checkbox
                id="renewal-policy"
                onCheckedChange={(checked) => {
                  form.setValue('applyToCurrentCustomers', !!checked);
                }}
              />
              <div className="space-y-1 leading-none">
                <Label
                  htmlFor="renewal-policy"
                  className="text-sm font-medium leading-none cursor-pointer"
                >
                  Apply to current customers on this plan from next subscription renewal
                </Label>
                <p className="text-xs text-muted-foreground">
                  Existing subscribers will be transitioned to this new configuration at the end of their current billing cycle.
                </p>
              </div>
            </div>

            <div className="flex justify-end items-center gap-3 pt-4">
              {mode === "view" ? (
                <Button 
                  onClick={() => onEditStep(1)}
                  className="bg-blue-600 hover:bg-blue-700 flex items-center justify-center gap-2"
                  data-testid="button-edit-plan"
                >
                  <Edit className="w-4 h-4" />
                  Edit Plan
                </Button>
              ) : isMyPlanEdit ? (
                <Button 
                  onClick={() => {
                    if (!hasUnsavedChanges) {
                      toast({
                        title: "No Changes",
                        description: "No modifications have been made to the plan.",
                      });
                      return;
                    }
                    setShowForkConfirm(true);
                  }}
                  className="bg-primary hover:bg-primary/90 flex items-center justify-center gap-2"
                  disabled={isForkSaving}
                  data-testid="button-save-my-plan"
                >
                  <Save className="w-4 h-4" />
                  {isForkSaving ? 'Saving...' : 'Save Changes'}
                </Button>
              ) : (
                <Button 
                  onClick={() => setShowDeployModal(true)}
                  className="bg-primary hover:bg-primary/90 flex items-center justify-center gap-2"
                  disabled={isDeploying}
                  data-testid="button-deploy-plan"
                >
                  <Rocket className="w-4 h-4" />
                  {isDeploying ? 'Deploying...' : 'Deploy Plan'}
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
      )}

      {/* Navigation Buttons */}
      <StepNavigationButtons currentStep={6} />

      {/* SIM Profile Details Dialog */}
      <Dialog open={showSimProfileModal} onOpenChange={setShowSimProfileModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Cpu className="w-5 h-5 text-purple-600" />
              SIM Profile Details
            </DialogTitle>
            <DialogDescription>
              Provisioning configuration for this plan
            </DialogDescription>
          </DialogHeader>
          {autoAssignedSimProfile && (
            <div className="space-y-4">
              {/* Profile Identity */}
              <div className="bg-purple-50 dark:bg-transparent dark:border dark:border-purple-800 rounded-lg p-4">
                <h4 className="font-medium text-purple-800 dark:text-purple-200 mb-3 flex items-center gap-2">
                  <Signal className="w-4 h-4" />
                  Profile Identity
                </h4>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <span className="text-muted-foreground block text-xs">Profile Name</span>
                    <span className="font-medium">{autoAssignedSimProfile.displayName || autoAssignedSimProfile.name}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-xs">Profile Code</span>
                    <span className="font-mono text-purple-600 dark:text-purple-400">{autoAssignedSimProfile.profileCode}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-xs">MCC/MNC</span>
                    <span className="font-mono font-medium">{autoAssignedSimProfile.mcc}/{autoAssignedSimProfile.mnc}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-xs">Provider</span>
                    <span className="font-medium">{autoAssignedSimProfile.providerName || 'N/A'}</span>
                  </div>
                </div>
              </div>

              {/* Secure Keys Status */}
              <div className="bg-orange-50 dark:bg-transparent rounded-lg p-4 border border-orange-200 dark:border-orange-800">
                <h4 className="font-medium text-orange-800 dark:text-orange-200 mb-3 flex items-center gap-2">
                  <Key className="w-4 h-4" />
                  Provisioning Keys
                </h4>
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-background rounded px-3 py-2 border border-orange-200 dark:border-orange-800">
                    <span className="text-muted-foreground block text-xs">Key 1 (Ki)</span>
                    <Badge variant={autoAssignedSimProfile.hasKey1 ? "default" : "secondary"} className="mt-1">
                      {autoAssignedSimProfile.hasKey1 ? 'Configured' : 'Not configured'}
                    </Badge>
                  </div>
                  <div className="bg-background rounded px-3 py-2 border border-orange-200 dark:border-orange-800">
                    <span className="text-muted-foreground block text-xs">Key 2 (OPC)</span>
                    <Badge variant={autoAssignedSimProfile.hasKey2 ? "default" : "secondary"} className="mt-1">
                      {autoAssignedSimProfile.hasKey2 ? 'Configured' : 'Not configured'}
                    </Badge>
                  </div>
                </div>
                <p className="text-xs text-orange-600 dark:text-orange-300 mt-3 italic">
                  Provisioning keys are securely stored and not displayed for security.
                </p>
              </div>

              {/* Capabilities */}
              <div className="bg-muted rounded-lg p-4">
                <h4 className="font-medium text-foreground mb-3">Capabilities</h4>
                <div className="flex flex-wrap gap-2">
                  <Badge variant={autoAssignedSimProfile.voiceEnabled ? "default" : "secondary"}>
                    {autoAssignedSimProfile.voiceEnabled ? '✓ Voice' : '✗ Voice'}
                  </Badge>
                  <Badge variant={autoAssignedSimProfile.smsEnabled ? "default" : "secondary"}>
                    {autoAssignedSimProfile.smsEnabled ? '✓ SMS' : '✗ SMS'}
                  </Badge>
                  <Badge variant={autoAssignedSimProfile.roamingEnabled ? "default" : "secondary"}>
                    {autoAssignedSimProfile.roamingEnabled ? '✓ Roaming' : '✗ Roaming'}
                  </Badge>
                  <Badge variant="outline" className="capitalize">
                    {autoAssignedSimProfile.profileType || 'consumer'}
                  </Badge>
                </div>
              </div>

              {/* IMSI Count if available */}
              {autoAssignedSimProfile.imsiCount !== undefined && (
                <div className="text-sm text-muted-foreground text-center">
                  <span className="font-medium">{autoAssignedSimProfile.imsiCount.toLocaleString()}</span> IMSIs available in inventory
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowSimProfileModal(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* World Map Dialog */}
      <Dialog open={showWorldMap} onOpenChange={setShowWorldMap}>
        <DialogContent className="max-w-4xl max-h-[80vh]">
          <DialogHeader>
            <DialogTitle>Plan Coverage Map</DialogTitle>
            <DialogDescription>
              Visual representation of home and roaming coverage areas
            </DialogDescription>
          </DialogHeader>
          <div className="w-full h-96">
            <WorldMap />
          </div>
        </DialogContent>
      </Dialog>

      {/* Deploy Confirmation Modal */}
      <Dialog open={showDeployModal} onOpenChange={setShowDeployModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Deploy Plan Configuration</DialogTitle>
            <DialogDescription>
              Are you sure you want to deploy this plan? This action will make the plan available to users.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDeployModal(false)}>
              Cancel
            </Button>
            <Button onClick={handleDeploy} disabled={isDeploying}>
              {isDeploying ? 'Deploying...' : 'Deploy Now'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showForkConfirm} onOpenChange={setShowForkConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save Plan Changes</DialogTitle>
            <DialogDescription>
              Your changes will be saved as a new plan version. The original plan will remain unchanged. Do you want to continue?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForkConfirm(false)}>
              Cancel
            </Button>
            <Button 
              onClick={async () => {
                if (onForkAndSave) {
                  setIsForkSaving(true);
                  try {
                    await onForkAndSave();
                    setShowForkConfirm(false);
                  } catch (error) {
                    toast({
                      title: "Error",
                      description: "Failed to save changes. Please try again.",
                      variant: "destructive",
                    });
                  } finally {
                    setIsForkSaving(false);
                  }
                }
              }} 
              disabled={isForkSaving}
            >
              {isForkSaving ? 'Saving...' : 'Save Changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Impacted Customers Details Modal */}
      <Dialog open={showImpactedDetails} onOpenChange={setShowImpactedDetails}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Impacted Customers</DialogTitle>
            <DialogDescription>
              Future functionality
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowImpactedDetails(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CFO Estimate Modal */}
      <Dialog open={cfoEstimateModal} onOpenChange={setCFOEstimateModal}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>AI Plan Analysis</DialogTitle>
            <DialogDescription>
              Comprehensive analysis of your plan configuration
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-96 overflow-y-auto">
            {isGeneratingEstimate ? (
              <div className="flex items-center justify-center py-8">
                <div className="text-center">
                  <Sparkles className="w-8 h-8 mx-auto mb-4 animate-pulse text-purple-600" />
                  <p>Analyzing your plan configuration...</p>
                </div>
              </div>
            ) : cfoEstimate ? (
              <div className="space-y-6">
                {/* ARPU Breakdown */}
                <div className="grid grid-cols-2 gap-4">
                  <div className="bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-4">
                    <Label className="text-sm text-blue-600 dark:text-blue-400 font-medium">Voice ARPU</Label>
                    <p className="text-2xl font-bold text-blue-900 dark:text-blue-200 mt-1">
                      ${cfoEstimate.estimatedVoiceARPU || '0.00'}
                    </p>
                  </div>
                  <div className="bg-green-50 dark:bg-transparent dark:border dark:border-green-800 rounded-lg p-4">
                    <Label className="text-sm text-green-600 dark:text-green-400 font-medium">Text ARPU</Label>
                    <p className="text-2xl font-bold text-green-900 dark:text-green-200 mt-1">
                      ${cfoEstimate.estimatedTextARPU || '0.00'}
                    </p>
                  </div>
                  <div className="bg-purple-50 dark:bg-transparent dark:border dark:border-purple-800 rounded-lg p-4">
                    <Label className="text-sm text-purple-600 dark:text-purple-400 font-medium">Data ARPU</Label>
                    <p className="text-2xl font-bold text-purple-900 dark:text-purple-200 mt-1">
                      ${cfoEstimate.estimatedDataARPU || '0.00'}
                    </p>
                  </div>
                  <div className="bg-gradient-to-br from-orange-50 to-orange-100 dark:bg-none dark:bg-transparent rounded-lg p-4 border-2 border-orange-200 dark:border-orange-800">
                    <Label className="text-sm text-orange-600 dark:text-orange-400 font-medium">Total ARPU</Label>
                    <p className="text-2xl font-bold text-orange-900 dark:text-orange-200 mt-1">
                      ${cfoEstimate.totalARPU || '0.00'}
                    </p>
                  </div>
                </div>

                {/* Network Distribution */}
                <div className="bg-muted rounded-lg p-4">
                  <h4 className="font-medium text-foreground mb-3">Network Revenue Distribution</h4>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label className="text-sm text-muted-foreground">Home Network</Label>
                      <p className="text-lg font-bold text-foreground">
                        {cfoEstimate.homeNetworkPortion || '100%'}
                      </p>
                    </div>
                    <div>
                      <Label className="text-sm text-muted-foreground">Roaming Network</Label>
                      <p className="text-lg font-bold text-foreground">
                        {cfoEstimate.roamingNetworkPortion || '0%'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Analysis */}
                {cfoEstimate.analysis && (
                  <div className="bg-blue-50 dark:bg-transparent rounded-lg p-4 border border-blue-200 dark:border-blue-800">
                    <h4 className="font-medium text-blue-900 dark:text-blue-200 mb-2 flex items-center gap-2">
                      <Info className="w-4 h-4" />
                      Analysis
                    </h4>
                    <p className="text-sm text-blue-800 dark:text-blue-300 leading-relaxed">
                      {cfoEstimate.analysis}
                    </p>
                  </div>
                )}
              </div>
            ) : cfoEstimateError ? (
              <div className="space-y-4">
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>{cfoEstimateError}</AlertDescription>
                </Alert>
                <div className="flex justify-center">
                  <Button onClick={generateCFOEstimate} variant="outline" data-testid="button-retry-estimate">
                    <RotateCcw className="w-4 h-4 mr-2" />
                    Retry Analysis
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-muted-foreground">Click retry to generate analysis.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Template Management Dialogs */}
      {!subscriberMode && <SelectTemplateDialog
        open={showSelectTemplate} 
        onOpenChange={setShowSelectTemplate} 
      />}

      {/* Save Template Dialog */}
      {!subscriberMode && showSaveTemplate && (
        <SaveTemplateDialog 
          open={showSaveTemplate} 
          onOpenChange={setShowSaveTemplate}
        />
      )}

      </div>
  );
}
function ServiceProfileSummary({ profileId }: { profileId?: string | null }) {
  const { data: profiles = [] } = useQuery<Array<{ id: string; code: string; name: string; country: string; simType: string }>>({
    queryKey: ["/api/service-profiles"],
  });
  if (!profileId) {
    return <p className="text-muted-foreground italic">Not tagged</p>;
  }
  const sel = profiles.find((p) => p.id === profileId);
  if (!sel) {
    return <p className="text-muted-foreground font-mono text-xs break-all">{profileId}</p>;
  }
  return (
    <p className="text-muted-foreground break-words">
      <span className="font-medium text-foreground">{sel.name}</span>{" "}
      <span className="text-xs">({sel.country} · {sel.simType})</span>
    </p>
  );
}

function BrandSummary({ brandId }: { brandId?: string | null }) {
  const { data: brands = [] } = useQuery<Array<{ id: string; name: string; status?: string | null }>>({
    queryKey: ["/api/admin/brands"],
    retry: false,
  });
  if (!brandId) {
    return (
      <p className="text-muted-foreground break-words" data-testid="text-plan-brand">
        <span className="font-medium text-foreground">Global</span>{" "}
        <span className="text-xs italic">(no owning brand)</span>
      </p>
    );
  }
  const sel = brands.find((b) => b.id === brandId);
  if (!sel) {
    return (
      <p className="text-muted-foreground font-mono text-xs break-all" data-testid="text-plan-brand">
        {brandId}
      </p>
    );
  }
  return (
    <p className="text-muted-foreground break-words" data-testid="text-plan-brand">
      <span className="font-medium text-foreground">{sel.name}</span>
      {sel.status && sel.status !== "active" && (
        <span className="text-xs ml-1 italic">({sel.status})</span>
      )}
    </p>
  );
}
