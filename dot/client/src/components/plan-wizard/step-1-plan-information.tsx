import {useWizardReadOnly} from "./wizard-readonly-context";
import { includesCountry } from "./coverage-countries";
import { Link } from "wouter";
import { useFormContext } from "react-hook-form";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { COUNTRIES, ROAMING_COUNTRIES, DURATION_OPTIONS, GRACE_PERIOD_OPTIONS, ELIGIBILITY_OPTIONS, DEPLOYMENT_OPTIONS } from "@/lib/constants";
import { usePlanWizard } from "@/hooks/use-plan-wizard";
import { useCarrierNetworks } from "@/hooks/use-carrier-networks";
import { HelpCircle, Globe, Wifi, DollarSign, Sparkles, FileText, Home, Satellite, Shield, Phone, MessageSquare, Crown, MapPin, AlertCircle, ExternalLink, Network, Radio, Plus, X } from "lucide-react";
import { useLocation } from "wouter";
import { Badge } from "@/components/ui/badge";
import type { Brand, NetworkSteeringCountryConfig, ServiceProfile } from "@shared/schema";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import { formatDistanceToNow } from "date-fns";
import { Separator } from "@/components/ui/separator";
import TemplateSelector from "./template-selector";
import WorldMap from "./world-map";
import StepNavigationButtons from "./step-navigation-buttons";
import { ReadOnlyFieldset } from "./wizard-readonly-context";
import ManageSupportedCountriesDialog from "./manage-supported-countries-dialog";
import { USCoverageMap } from "@/components/coverage/USCoverageMap";
import { isValidCurp, normalizeCurp, CURP_FORMAT_MESSAGE } from "@shared/curp";

export default function Step1PlanInformation() {
  const {subscriberMode}=useWizardReadOnly();
  const form = useFormContext();
  const { nextStep } = usePlanWizard();
  const { toast } = useToast();
  const { carriersByCountry } = useCarrierNetworks();

  // Task #413: non-blocking Mexico CURP prompt. Plan-level only and never
  // required — the plan can be saved without one. If a value is entered we
  // validate its 18-char format and surface an inline message.
  const [mexicoCurp, setMexicoCurp] = useState("");
  const mexicoCurpInvalid = mexicoCurp.trim().length > 0 && !isValidCurp(normalizeCurp(mexicoCurp));

  // Check for template data to edit
  useEffect(() => {
    if (subscriberMode) return;
    const editData = sessionStorage.getItem('edit_template_data');
    if (editData) {
      try {
        const parsedData = JSON.parse(editData);
        // Reset form with template data
        Object.keys(parsedData).forEach(key => {
          form.setValue(key, parsedData[key]);
        });
        
        const templateUid = sessionStorage.getItem('edit_template_uid');
        if (templateUid) {
          form.setValue('templateUid', templateUid);
        }
        
        // Clear after applying
        sessionStorage.removeItem('edit_template_data');
        sessionStorage.removeItem('edit_template_uid');
        sessionStorage.removeItem('edit_template_id');
      } catch (e) {
        console.error("Failed to parse edit template data", e);
      }
    }
  }, [form]);

  const [showTemplateSelector, setShowTemplateSelector] = useState(false);
  const [showManageCountries, setShowManageCountries] = useState(false);
  const [showCoverageMap, setShowCoverageMap] = useState(false);

  const applyDeviceManagement = form.watch("applyDeviceManagement");

  // Validation function for navigation buttons
  const validateBeforeNext = async () => {
    // Carrier-aware guard: any country with Advanced Network Settings enabled
    // must have a Primary carrier selected before the admin can proceed.
    const steeringConfig = (form.getValues('networkSteeringConfig') || {}) as Record<string, NetworkSteeringCountryConfig>;
    const missingPrimary = Object.entries(steeringConfig).some(([countryName, cfg]) => {
      if (!cfg?.enabled) return false;
      if ((carriersByCountry[countryName] || []).length === 0) return false;
      return !Object.values(cfg.carrierPriorities || {}).includes('primary');
    });
    if (missingPrimary) {
      toast({
        title: "Network preference required",
        description: "Select a Primary carrier for each country with Advanced Network Settings enabled.",
        variant: "destructive",
      });
    }
    const baseValid = await form.trigger(['name', 'eligibility', 'country', 'networkSteeringConfig']);
    return baseValid && !missingPrimary;
  };

  // This function is defined here to be used in the JSX
  const generateAIPlanButton = () => {
    return subscriberMode ? null : <AISetupButton />;
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-8">
      <div className="mb-8">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-semibold text-foreground mb-2">Step 1 of 6: Plan Information</h2>
            <p className="text-muted-foreground">Configure basic plan details and eligibility settings.</p>
          </div>
          <div className="flex flex-col items-end gap-1 text-sm text-muted-foreground">
            {form.watch('updatedAt') && (
              <span>Last updated {formatDistanceToNow(new Date(form.watch('updatedAt')), { addSuffix: true })}</span>
            )}
            <span className="font-mono text-xs">{form.watch('templateUid') || form.watch('id') || 'New Plan'}</span>
          </div>
        </div>
      </div>

      <div className="bg-background rounded-xl border border-border p-6 space-y-6">
        <ReadOnlyFieldset className="space-y-6">
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center gap-2">
                Name
                <Tooltip>
                  <TooltipTrigger>
                    <HelpCircle className="w-4 h-4 text-muted-foreground" />
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>The display name for this plan</p>
                  </TooltipContent>
                </Tooltip>
                <HelpCircle 
                  className="h-3.5 w-3.5 text-blue-500 cursor-pointer hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors" 
                  onClick={() => {
                    const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                    if (pill) pill.click();
                    setTimeout(() => {
                      const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                      if (textarea) {
                        textarea.value = "What is a Plan Name in Dot and what are the best practices for naming?";
                        const event = new Event('input', { bubbles: true });
                        textarea.dispatchEvent(event);
                      }
                    }, 500);
                  }}
                />
              </FormLabel>
              <FormControl>
                <Input placeholder="e.g., Enterprise Pro Plan" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center gap-2">
                Description (Optional)
                <Tooltip>
                  <TooltipTrigger>
                    <HelpCircle className="w-4 h-4 text-muted-foreground" />
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>Optional description of the plan features</p>
                  </TooltipContent>
                </Tooltip>
              </FormLabel>
              <FormControl>
                <Textarea 
                  placeholder="This is demo plan to show unlimited plan creation."
                  className="min-h-[100px]"
                  {...field} 
                />
              </FormControl>
              <div className="flex flex-wrap gap-2 mt-2">
                {!field.value && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-xs"
                    onClick={() => {
                      const suggestions = [
                        "Premium plan with unlimited data, talk, and text for power users.",
                        "Affordable family plan perfect for staying connected with loved ones.",
                        "Business-grade plan with enhanced security and priority support.",
                        "Travel-friendly plan with international roaming and data coverage.",
                        "Student plan offering great value with flexible data options.",
                        "Enterprise solution with advanced features and dedicated support.",
                        "Budget-friendly plan with essential connectivity features.",
                        "High-speed data plan designed for streaming and gaming enthusiasts.",
                        "Flexible monthly plan with no long-term commitments required.",
                        "Corporate plan with shared data pools and management tools."
                      ];
                      const randomSuggestion = suggestions[Math.floor(Math.random() * suggestions.length)];
                      field.onChange(randomSuggestion);
                    }}
                  >
                    ✨ AI Suggest Description
                  </Button>
                )}
                {!subscriberMode && !field.value && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowTemplateSelector(true)}
                    className="flex items-center gap-2 text-xs"
                  >
                    <FileText className="w-3 h-3" />
                    Use Template
                  </Button>
                )}
                {!subscriberMode && field.value && (
                  <AISetupButton />
                )}
              </div>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Task #231: Service type toggle. Wireless plans show the existing
            mobile fields below; broadband (Home Internet) plans surface
            speed and contract-term inputs and bypass mobile-only sections
            during ordering. */}
        <FormField
          control={form.control}
          name="serviceType"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center gap-2">
                Service type
                <Tooltip>
                  <TooltipTrigger>
                    <HelpCircle className="w-4 h-4 text-muted-foreground" />
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>Wireless = mobile / eSIM plan. Broadband = Home Internet (gateway-delivered).</p>
                  </TooltipContent>
                </Tooltip>
              </FormLabel>
              <FormControl>
                <RadioGroup
                  onValueChange={field.onChange}
                  value={field.value || "wireless"}
                  className="flex flex-col sm:flex-row gap-3"
                  data-testid="radio-service-type"
                >
                  <label className="flex items-center gap-2 border rounded-md px-3 py-2 cursor-pointer flex-1">
                    <RadioGroupItem value="wireless" id="svc-wireless" data-testid="radio-service-type-wireless" />
                    <span className="font-medium">Wireless (mobile / eSIM)</span>
                  </label>
                  <label className="flex items-center gap-2 border rounded-md px-3 py-2 cursor-pointer flex-1">
                    <RadioGroupItem value="broadband" id="svc-broadband" data-testid="radio-service-type-broadband" />
                    <span className="font-medium">Home Internet (broadband)</span>
                  </label>
                </RadioGroup>
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {form.watch("serviceType") === "broadband" && (
          <Card data-testid="card-broadband-fields">
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Wifi className="w-4 h-4" /> Home Internet details
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-3">
              <FormField
                control={form.control}
                name="downloadMbps"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Download (Mbps)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={1}
                        placeholder="1000"
                        value={field.value ?? ""}
                        onChange={(e) =>
                          field.onChange(e.target.value === "" ? null : parseInt(e.target.value))
                        }
                        data-testid="input-download-mbps"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="uploadMbps"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Upload (Mbps)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={1}
                        placeholder="100"
                        value={field.value ?? ""}
                        onChange={(e) =>
                          field.onChange(e.target.value === "" ? null : parseInt(e.target.value))
                        }
                        data-testid="input-upload-mbps"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="contractTermMonths"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Default contract (months)</FormLabel>
                    <FormControl>
                      <Select
                        value={field.value === null || field.value === undefined ? "0" : String(field.value)}
                        onValueChange={(v) => field.onChange(v === "" ? null : parseInt(v))}
                      >
                        <SelectTrigger data-testid="select-contract-term-months">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="0">Month-to-month</SelectItem>
                          <SelectItem value="12">12 months</SelectItem>
                          <SelectItem value="24">24 months</SelectItem>
                          <SelectItem value="36">36 months</SelectItem>
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>
        )}

        {!subscriberMode && <BrandPicker />}
        {!subscriberMode && <ServiceProfilePicker />}

        <div>
          <FormLabel className="text-base font-medium mb-4 block">Eligibility</FormLabel>
          <FormField
            control={form.control}
            name="eligibility"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <RadioGroup
                    onValueChange={field.onChange}
                    value={field.value}
                    className="flex flex-col space-y-3"
                  >
                    <div className="flex items-start space-x-3">
                      <RadioGroupItem value="Individual" id="individual" className="mt-1" />
                      <div className="space-y-1 leading-none flex-1">
                        <Label htmlFor="individual" className="font-medium">
                          Individual
                        </Label>
                        <p className="text-sm text-muted-foreground">
                          Can be used on a single Line or in Individual Line Groups, in which each Line consumes its own resources defined in the Plan.
                        </p>
                      </div>
                    </div>

                    <div className="flex items-start space-x-3">
                      <RadioGroupItem value="Pooled" id="pooled" className="mt-1" />
                      <div className="space-y-1 leading-none flex-1">
                        <Label htmlFor="pooled" className="font-medium">
                          Pooled
                        </Label>
                        <p className="text-sm text-muted-foreground">
                          Can be granted as a Pooled Plan in a Shared Line Group, allowing multiple Lines to contribute to shared Balance in real time.
                        </p>
                        {field.value === "Pooled" && (
                          <div className="mt-3 bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-4">
                            <FormField
                              control={form.control}
                              name="maxPooledLines"
                              render={({ field: maxLinesField }) => (
                                <FormItem>
                                  <FormLabel className="text-sm font-medium">Maximum number of lines</FormLabel>
                                  <FormControl>
                                    <Input
                                      type="number"
                                      min="1"
                                      placeholder="e.g., 5"
                                      {...maxLinesField}
                                      onChange={(e) => maxLinesField.onChange(parseInt(e.target.value) || null)}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-start space-x-3">
                      <RadioGroupItem value="Shared" id="shared" className="mt-1" />
                      <div className="space-y-1 leading-none flex-1">
                        <Label htmlFor="shared" className="font-medium">
                          Shared
                        </Label>
                        <p className="text-sm text-muted-foreground">
                          Can be shared within Shared Line Group, with defined priority. Individual Lines other Plans do not affect shared Balance.
                        </p>
                        {field.value === "Shared" && (
                          <div className="mt-3 bg-purple-50 dark:bg-transparent dark:border dark:border-purple-800 rounded-lg p-4">
                            <FormField
                              control={form.control}
                              name="maxSharedLines"
                              render={({ field: maxLinesField }) => (
                                <FormItem>
                                  <FormLabel className="text-sm font-medium">Maximum number of lines</FormLabel>
                                  <FormControl>
                                    <Input
                                      type="number"
                                      min="1"
                                      placeholder="e.g., 10"
                                      {...maxLinesField}
                                      onChange={(e) => maxLinesField.onChange(parseInt(e.target.value) || null)}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </RadioGroup>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="externalSku"
          render={({ field }) => (
            <FormItem>
              <FormLabel>External SKU (Optional)</FormLabel>
              <FormControl>
                <Input placeholder="e.g., AB12345" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="pt-4 border-t">
          <FormField
            control={form.control}
            name="applyDeviceManagement"
            render={({ field }) => (
              <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4 bg-red-50/30 dark:bg-transparent dark:border-red-800">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Shield className="h-5 w-5 text-red-600 dark:text-red-400" />
                    <FormLabel className="text-base font-semibold text-red-900 dark:text-red-200">Apply Device Management</FormLabel>
                    <HelpCircle 
                      className="h-4 w-4 text-red-400 cursor-pointer hover:text-red-600 dark:hover:text-red-300 transition-colors" 
                      onClick={() => {
                        const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                        if (pill) pill.click();
                        setTimeout(() => {
                          const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                          if (textarea) {
                            textarea.value = "How does Apply Device Management and IMEI blacklisting work in Dot?";
                            const event = new Event('input', { bubbles: true });
                            textarea.dispatchEvent(event);
                          }
                        }, 500);
                      }}
                    />
                  </div>
                  <p className="text-sm text-red-700 dark:text-red-300">
                    Block blacklisted devices (IMEI) from activating with this plan. Hourly network audits will automatically disconnect unauthorized devices.
                  </p>
                </div>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </FormItem>
            )}
          />

          {applyDeviceManagement && (
            <div className="mt-4 space-y-4 p-4 border rounded-lg bg-background border-red-100 dark:border-red-800 animate-in fade-in slide-in-from-top-2">
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400 font-medium">
                  <AlertCircle className="h-4 w-4" />
                  Devices on the IMEI blacklist will be blocked from network activation
                </div>
                <div className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400 font-medium">
                  <Shield className="h-4 w-4" />
                  Active sessions will be audited hourly and disconnected if IMEI is blacklisted
                </div>
                <Link href="/admin/device-management" className="text-sm text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1">
                  Manage Device Blacklist <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            </div>
          )}
        </div>

        {/* Home Configuration */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Home className="w-5 h-5 text-blue-500" />
              Home Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <div>
              <p className="text-sm text-muted-foreground mb-4">Configure the countries from where the Lines will use this Plan.</p>

              <FormField
                control={form.control}
                name="country"
                render={({ field }) => (
                  <FormItem>
                    <FormControl>
                      <div className="space-y-4">
                        {COUNTRIES.map((country) => {
                          const currentValues = Array.isArray(field.value) ? field.value : [];
                          const isSelected = includesCountry(currentValues, country.value);
                          return (
                            <div key={country.value} className="border rounded-lg p-3 sm:p-4">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div className="flex items-center space-x-3">
                                  <Checkbox
                                    id={country.value}
                                    checked={isSelected}
                                    onCheckedChange={(checked) => {
                                      if (checked) {
                                        field.onChange([...currentValues, country.value]);
                                      } else {
                                        field.onChange(currentValues.filter((v: string) => !includesCountry([v], country.value)));
                                      }
                                    }}
                                  />
                                  <Label 
                                    htmlFor={country.value}
                                    className="cursor-pointer font-medium"
                                  >
                                    {country.label}
                                  </Label>
                                </div>
                                
                                {isSelected && (country.value === 'United States' || country.value === 'Mexico') && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => setShowCoverageMap(true)}
                                    className="flex items-center gap-1 w-full sm:w-auto justify-center"
                                  >
                                    <MapPin className="h-4 w-4" />
                                    View Coverage Area
                                  </Button>
                                )}
                                </div>

                              {/* Country-specific fields below each country */}
                              {country.value === 'United States' && (
                                <div className="mt-3 pl-7">
                                  <FormField
                                    control={form.control}
                                    name="fccUniquePlanId"
                                    render={({ field: fccField }) => (
                                      <FormItem>
                                        <FormLabel className="text-sm text-muted-foreground">FCC Unique Plan ID</FormLabel>
                                        <FormControl>
                                          <Input 
                                            placeholder="Enter FCC Unique Plan ID" 
                                            value={fccField.value ?? ''}
                                            onChange={(e) => fccField.onChange(e.target.value)}
                                            onBlur={fccField.onBlur}
                                            name={fccField.name}
                                            ref={fccField.ref}
                                            className="text-sm w-full"
                                            disabled={!isSelected}
                                          />
                                        </FormControl>
                                        <FormMessage />
                                      </FormItem>
                                    )}
                                  />
                                </div>
                              )}

                              {country.value === 'Mexico' && (
                                <div className="mt-3 pl-7 space-y-3">
                                  <FormField
                                    control={form.control}
                                    name="mexRegulatorId"
                                    render={({ field: mexField }) => (
                                      <FormItem>
                                        <FormLabel className="text-sm text-muted-foreground">Mexico Regulatory ID</FormLabel>
                                        <FormControl>
                                          <Input 
                                            placeholder="Enter Mexico Regulatory ID" 
                                            value={mexField.value ?? ''}
                                            onChange={(e) => mexField.onChange(e.target.value)}
                                            onBlur={mexField.onBlur}
                                            name={mexField.name}
                                            ref={mexField.ref}
                                            className="text-sm w-full"
                                            disabled={!isSelected}
                                          />
                                        </FormControl>
                                        <FormMessage />
                                      </FormItem>
                                    )}
                                  />

                                  {isSelected && (
                                    <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-transparent dark:border-amber-800 p-3">
                                      <div className="flex items-start gap-2 text-sm text-amber-900 dark:text-amber-100">
                                        <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                                        <div className="space-y-2 w-full">
                                          <p>
                                            Mexican regulation ties wireless lines to a subscriber's
                                            CURP. You can note a CURP here, but it's optional — the
                                            plan can be saved without one. A valid CURP will be
                                            required when a subscriber activates a Mexico line.
                                          </p>
                                          <Input
                                            placeholder="CURP (18 characters, optional)"
                                            value={mexicoCurp}
                                            onChange={(e) => setMexicoCurp(e.target.value.toUpperCase())}
                                            maxLength={18}
                                            className="text-sm w-full uppercase font-mono tracking-wide bg-background"
                                            data-testid="input-plan-mexico-curp"
                                          />
                                          {mexicoCurpInvalid && (
                                            <p className="text-xs text-rose-600 dark:text-rose-400" data-testid="text-plan-curp-error">
                                              {CURP_FORMAT_MESSAGE}
                                            </p>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}

                              {isSelected && (
                                <FormField
                                  control={form.control}
                                  name="networkSteeringConfig"
                                  render={({ field: steeringField }) => {
                                    const config = (steeringField.value as Record<string, NetworkSteeringCountryConfig>) || {};
                                    const countryConfig: NetworkSteeringCountryConfig = config[country.value] || { enabled: false, steeringMode: "automated", notificationType: "sms", notificationMessage: "We have detected better quality network available. Would you like to switch?" };
                                    const updateCountryConfig = (updates: Partial<NetworkSteeringCountryConfig>) => {
                                      steeringField.onChange({
                                        ...config,
                                        [country.value]: { ...countryConfig, ...updates }
                                      });
                                    };
                                    const carrierPriorities = countryConfig.carrierPriorities || {};
                                    // Graceful degradation: show configured (active) carriers plus any
                                    // carrier this plan already references, even if it was since removed
                                    // from the admin catalog, so existing selections aren't lost.
                                    const configuredCarriers = carriersByCountry[country.value] || [];
                                    const carriers = Array.from(
                                      new Set([...configuredCarriers, ...Object.keys(carrierPriorities)])
                                    );
                                    const PRIORITY_LABELS: Record<string, string> = { primary: "Primary", secondary: "Secondary", tertiary: "Tertiary" };
                                    // Only expose as many priority slots as there are carriers.
                                    const availablePriorities = (["primary", "secondary", "tertiary"] as const).slice(0, Math.min(carriers.length, 3));
                                    const updateCarrierPriority = (carrier: string, value: string) => {
                                      const next = { ...carrierPriorities };
                                      if (value === "none") {
                                        delete next[carrier];
                                      } else {
                                        // Enforce one carrier per priority: clear any other carrier
                                        // currently holding the chosen priority.
                                        for (const key of Object.keys(next)) {
                                          if (next[key] === value) delete next[key];
                                        }
                                        next[carrier] = value as "primary" | "secondary" | "tertiary";
                                      }
                                      updateCountryConfig({ carrierPriorities: next });
                                    };
                                    const hasPrimary = Object.values(carrierPriorities).includes("primary");
                                    return (
                                      <div className="mt-3 pl-7">
                                        <div className="flex items-center space-x-2">
                                          <Checkbox
                                            id={`steering-${country.value}`}
                                            checked={countryConfig.enabled || false}
                                            onCheckedChange={(checked) => updateCountryConfig({ enabled: !!checked })}
                                          />
                                          <Label htmlFor={`steering-${country.value}`} className="cursor-pointer text-sm font-medium flex items-center gap-1.5">
                                            <Network className="w-4 h-4 text-purple-500" />
                                            Advanced Network Settings
                                          </Label>
                                        </div>

                                        {countryConfig.enabled && (
                                          <div className="mt-3 space-y-4 border rounded-lg p-4 bg-muted/30">
                                            {carriers.length > 0 && (
                                              <div>
                                                <p className="text-xs text-muted-foreground mb-1">Network Preference Order</p>
                                                <p className="text-[11px] text-muted-foreground mb-2">Assign each carrier a priority. Leave a carrier unassigned to exclude it. A Primary carrier is required.</p>
                                                <div className="space-y-2">
                                                  {carriers.map((carrier) => {
                                                    const current = carrierPriorities[carrier] || "none";
                                                    // A priority is taken if another carrier already holds it.
                                                    const takenByOther = (priority: string) =>
                                                      Object.entries(carrierPriorities).some(([c, p]) => c !== carrier && p === priority);
                                                    return (
                                                      <div key={carrier} className="flex items-center justify-between gap-2">
                                                        <span className="text-sm flex items-center gap-1.5">
                                                          <Radio className="w-3.5 h-3.5 text-purple-500" />
                                                          {carrier}
                                                        </span>
                                                        <Select
                                                          value={current}
                                                          onValueChange={(val) => updateCarrierPriority(carrier, val)}
                                                        >
                                                          <SelectTrigger className="w-36 h-8 text-xs" data-testid={`select-carrier-priority-${country.value}-${carrier}`}>
                                                            <SelectValue placeholder="Unassigned" />
                                                          </SelectTrigger>
                                                          <SelectContent>
                                                            <SelectItem value="none">Unassigned</SelectItem>
                                                            {availablePriorities.map((priority) => (
                                                              <SelectItem
                                                                key={priority}
                                                                value={priority}
                                                                disabled={takenByOther(priority)}
                                                              >
                                                                {PRIORITY_LABELS[priority]}
                                                              </SelectItem>
                                                            ))}
                                                          </SelectContent>
                                                        </Select>
                                                      </div>
                                                    );
                                                  })}
                                                </div>
                                                {!hasPrimary && (
                                                  <p className="text-[11px] text-destructive mt-2 flex items-center gap-1" data-testid={`text-primary-required-${country.value}`}>
                                                    <AlertCircle className="w-3 h-3" />
                                                    Select a Primary carrier.
                                                  </p>
                                                )}
                                              </div>
                                            )}

                                            <div>
                                              <p className="text-sm font-medium mb-2">Steering Mode</p>
                                              <RadioGroup
                                                value={countryConfig.steeringMode || "automated"}
                                                onValueChange={(val) => updateCountryConfig({ steeringMode: val as NetworkSteeringCountryConfig["steeringMode"] })}
                                                className="space-y-3"
                                              >
                                                <div className="flex items-start space-x-2">
                                                  <RadioGroupItem value="automated" id={`automated-${country.value}`} className="mt-0.5" />
                                                  <div>
                                                    <Label htmlFor={`automated-${country.value}`} className="cursor-pointer text-sm font-medium">Automated Steering</Label>
                                                    <p className="text-xs text-muted-foreground">Steers based on network preference</p>
                                                  </div>
                                                </div>

                                                <div className="flex items-start space-x-2">
                                                  <RadioGroupItem value="userSteering" id={`userSteering-${country.value}`} className="mt-0.5" />
                                                  <div className="flex-1">
                                                    <Label htmlFor={`userSteering-${country.value}`} className="cursor-pointer text-sm font-medium">User Steering</Label>
                                                    <p className="text-xs text-muted-foreground">Informs users about network conditions and cost; user decides.</p>
                                                  </div>
                                                </div>
                                                {countryConfig.steeringMode === "userSteering" && (
                                                  <div className="ml-6 space-y-3 border-l-2 border-purple-200 pl-4">
                                                    <div>
                                                      <Label className="text-xs text-muted-foreground">Notification Type</Label>
                                                      <RadioGroup
                                                        value={countryConfig.notificationType || "sms"}
                                                        onValueChange={(val) => updateCountryConfig({ notificationType: val as NetworkSteeringCountryConfig["notificationType"] })}
                                                        className="flex gap-4 mt-1"
                                                      >
                                                        <div className="flex items-center space-x-1.5">
                                                          <RadioGroupItem value="sms" id={`notif-sms-${country.value}`} />
                                                          <Label htmlFor={`notif-sms-${country.value}`} className="text-sm cursor-pointer">SMS</Label>
                                                        </div>
                                                        <div className="flex items-center space-x-1.5">
                                                          <RadioGroupItem value="push" id={`notif-push-${country.value}`} />
                                                          <Label htmlFor={`notif-push-${country.value}`} className="text-sm cursor-pointer">Push Notification</Label>
                                                        </div>
                                                      </RadioGroup>
                                                    </div>
                                                    <div>
                                                      <Label className="text-xs text-muted-foreground">Notification Message</Label>
                                                      <Textarea
                                                        value={countryConfig.notificationMessage || "We have detected better quality network available. Would you like to switch?"}
                                                        onChange={(e) => updateCountryConfig({ notificationMessage: e.target.value })}
                                                        className="mt-1 text-sm"
                                                        rows={2}
                                                      />
                                                    </div>
                                                  </div>
                                                )}

                                                <div className="flex items-start space-x-2">
                                                  <RadioGroupItem value="costBased" id={`costBased-${country.value}`} className="mt-0.5" />
                                                  <div className="flex-1">
                                                    <Label htmlFor={`costBased-${country.value}`} className="cursor-pointer text-sm font-medium">Cost Based Steering</Label>
                                                    <p className="text-xs text-muted-foreground">Steers automatically based on cost thresholds.</p>
                                                  </div>
                                                </div>
                                                {countryConfig.steeringMode === "costBased" && (
                                                  <div className="ml-6 space-y-3 border-l-2 border-purple-200 pl-4">
                                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                                      <div>
                                                        <Label className="text-xs text-muted-foreground">Max Price / MB ($)</Label>
                                                        <Input
                                                          type="number"
                                                          step="0.01"
                                                          min="0"
                                                          placeholder="0.05"
                                                          value={countryConfig.maxPricePerMb || ""}
                                                          onChange={(e) => updateCountryConfig({ maxPricePerMb: e.target.value })}
                                                          className="mt-1 text-sm"
                                                        />
                                                      </div>
                                                      <div>
                                                        <Label className="text-xs text-muted-foreground">Max Price / Minute ($)</Label>
                                                        <Input
                                                          type="number"
                                                          step="0.01"
                                                          min="0"
                                                          placeholder="0.10"
                                                          value={countryConfig.maxPricePerMinute || ""}
                                                          onChange={(e) => updateCountryConfig({ maxPricePerMinute: e.target.value })}
                                                          className="mt-1 text-sm"
                                                        />
                                                      </div>
                                                      <div>
                                                        <Label className="text-xs text-muted-foreground">Max Price / SMS ($)</Label>
                                                        <Input
                                                          type="number"
                                                          step="0.01"
                                                          min="0"
                                                          placeholder="0.05"
                                                          value={countryConfig.maxPricePerSms || ""}
                                                          onChange={(e) => updateCountryConfig({ maxPricePerSms: e.target.value })}
                                                          className="mt-1 text-sm"
                                                        />
                                                      </div>
                                                    </div>
                                                  </div>
                                                )}

                                                <div className="flex items-start space-x-2">
                                                  <RadioGroupItem value="experienceBased" id={`experienceBased-${country.value}`} className="mt-0.5" />
                                                  <div className="flex-1">
                                                    <Label htmlFor={`experienceBased-${country.value}`} className="cursor-pointer text-sm font-medium">Experience Based Steering</Label>
                                                    <p className="text-xs text-muted-foreground">Steers automatically based on network quality thresholds.</p>
                                                  </div>
                                                </div>
                                                {countryConfig.steeringMode === "experienceBased" && (
                                                  <div className="ml-6 space-y-3 border-l-2 border-purple-200 pl-4">
                                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                                      <div>
                                                        <Label className="text-xs text-muted-foreground">Min Download (Mbps)</Label>
                                                        <Input
                                                          type="number"
                                                          step="1"
                                                          min="0"
                                                          placeholder="10"
                                                          value={countryConfig.minDownloadSpeed || ""}
                                                          onChange={(e) => updateCountryConfig({ minDownloadSpeed: e.target.value })}
                                                          className="mt-1 text-sm"
                                                        />
                                                      </div>
                                                      <div>
                                                        <Label className="text-xs text-muted-foreground">Max Latency (ms)</Label>
                                                        <Input
                                                          type="number"
                                                          step="1"
                                                          min="0"
                                                          placeholder="50"
                                                          value={countryConfig.maxLatency || ""}
                                                          onChange={(e) => updateCountryConfig({ maxLatency: e.target.value })}
                                                          className="mt-1 text-sm"
                                                        />
                                                      </div>
                                                      <div>
                                                        <Label className="text-xs text-muted-foreground">Min Signal (%)</Label>
                                                        <Input
                                                          type="number"
                                                          step="1"
                                                          min="0"
                                                          max="100"
                                                          placeholder="60"
                                                          value={countryConfig.minSignalStrength || ""}
                                                          onChange={(e) => updateCountryConfig({ minSignalStrength: e.target.value })}
                                                          className="mt-1 text-sm"
                                                        />
                                                      </div>
                                                    </div>
                                                  </div>
                                                )}
                                              </RadioGroup>
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  }}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
          </CardContent>
        </Card>
        </ReadOnlyFieldset>

        {/* Roaming Configuration */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Globe className="w-5 h-5 text-blue-500" />
              Roam Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <FormField
              control={form.control}
              name="enableRoaming"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                  <div className="space-y-0.5">
                    <FormLabel className="text-base">Enable roaming</FormLabel>
                    <p className="text-sm text-muted-foreground">
                      Allow end-users of this plan to roam outside of the 'Home Network(s)' using Data, Voice & SMS balances included in this Plan.
                    </p>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={(checked) => {
                        field.onChange(checked);
                        // Set default roaming coverage when enabling roaming
                        if (checked && !form.getValues('roamingCoverage')) {
                          form.setValue('roamingCoverage', 'specificCountries');
                        }
                      }}
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="sendWelcomeSms"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                  <div className="space-y-0.5">
                    <FormLabel className="text-base">Send Welcome SMS</FormLabel>
                    <p className="text-sm text-muted-foreground">
                      Automatically send a welcome SMS to users when roaming is activated.
                    </p>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value ?? false}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            {form.watch('sendWelcomeSms') !== false && (
              <FormField
                control={form.control}
                name="welcomeSmsMessage"
                render={({ field }) => {
                  const charCount = field.value?.length || 0;
                  const maxChars = 160;
                  
                  return (
                    <FormItem>
                      <FormLabel>Welcome SMS Message</FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="Welcome to our roaming service! You can now use your plan internationally."
                          className="min-h-[100px]"
                          maxLength={maxChars}
                          {...field}
                        />
                      </FormControl>
                      <div className="flex justify-between items-center">
                        <p className="text-sm text-muted-foreground">
                          Character count: {charCount}/{maxChars}
                        </p>
                        {charCount > 0 && (
                          <p className="text-xs text-muted-foreground">
                            {Math.ceil(charCount / 160)} SMS segment{Math.ceil(charCount / 160) > 1 ? 's' : ''}
                          </p>
                        )}
                      </div>
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
            )}

            <FormField
              control={form.control}
              name="sendPricingSms"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                  <div className="space-y-0.5">
                    <FormLabel className="text-base">Send Pricing SMS</FormLabel>
                    <p className="text-sm text-muted-foreground">
                      Automatically send pricing information SMS to users when roaming is activated.
                    </p>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value ?? false}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            {form.watch('sendPricingSms') && (
              <FormField
                control={form.control}
                name="pricingSmsMessage"
                render={({ field }) => {
                  const charCount = field.value?.length || 0;
                  const maxChars = 160;
                  
                  return (
                    <FormItem>
                      <FormLabel>Pricing SMS Message</FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="Roaming rates apply: $X.XX/min for calls, $X.XX/SMS, $X.XX/MB for data."
                          className="min-h-[100px]"
                          maxLength={maxChars}
                          {...field}
                        />
                      </FormControl>
                      <div className="flex justify-between items-center">
                        <p className="text-sm text-muted-foreground">
                          Character count: {charCount}/{maxChars}
                        </p>
                        {charCount > 0 && (
                          <p className="text-xs text-muted-foreground">
                            {Math.ceil(charCount / 160)} SMS segment{Math.ceil(charCount / 160) > 1 ? 's' : ''}
                          </p>
                        )}
                      </div>
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
            )}

            {form.watch('enableRoaming') && (
              <div className="space-y-6 bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-6">
                <div className="mb-4">
                  <Label className="text-lg font-semibold text-blue-800 dark:text-blue-200">Define Dot Available Partner Networks</Label>
                  <p className="text-sm text-blue-600 dark:text-blue-300 mt-1">Configure roaming options for partner networks</p>
                </div>

                <FormField
                  control={form.control}
                  name="roamingType"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-base font-medium">Charge Type</FormLabel>
                      <FormControl>
                        <Card className="p-4">
                          <div className="flex items-center space-x-3">
                            <Checkbox
                              id="rlh"
                              checked={field.value === "RoamLikeHome"}
                              onCheckedChange={(checked) => {
                                field.onChange(checked ? "RoamLikeHome" : "");
                              }}
                            />
                            <div className="flex-1">
                              <div className="flex items-center gap-2">
                                <Wifi className="w-4 h-4 text-green-600 dark:text-green-400" />
                                <Label htmlFor="rlh" className="font-medium text-green-700 dark:text-green-300 cursor-pointer">
                                  Roam Like Home
                                </Label>
                              </div>
                              <p className="text-sm text-muted-foreground mt-1">
                                One service triggerred charge within defined timeframe for specified services and unit allotment with consumption action.
                              </p>
                            </div>
                          </div>
                        </Card>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Roam Like Home Configuration */}
                {form.watch('roamingType') === 'RoamLikeHome' && (
                  <div className="bg-green-50 dark:bg-transparent dark:border dark:border-green-800 rounded-lg p-4 space-y-4">
                    <h4 className="font-medium text-green-800 dark:text-green-200">Roam Like Home Configuration</h4>

                    <FormField
                      control={form.control}
                      name="rlhTimeframe"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm">Usage Tracking Timeframe</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder="Select timeframe" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="1h">1 Hour</SelectItem>
                              <SelectItem value="24h">24 Hours</SelectItem>
                              <SelectItem value="7d">7 Days</SelectItem>
                              <SelectItem value="30d">30 Days</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name="rlhPricePerTimeframe"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm">Price per Timeframe</FormLabel>
                          <FormControl>
                            <div className="relative">
                              <DollarSign className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                              <Input
                                type="number"
                                step="0.01"
                                placeholder="0.00"
                                className="pl-9"
                                {...field}
                              />
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <FormField
                        control={form.control}
                        name="rlhOutgoingTalk"
                        render={({ field }) => (
                          <FormItem className="flex items-center space-x-2 space-y-0 bg-background p-2 sm:p-3 rounded border border-green-100 dark:border-green-800">
                            <FormControl>
                              <Checkbox
                                id="talk"
                                checked={field.value}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <Label htmlFor="talk" className="text-xs sm:text-sm font-medium cursor-pointer leading-tight">Outgoing Talk Usage</Label>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="rlhOutgoingText"
                        render={({ field }) => (
                          <FormItem className="flex items-center space-x-2 space-y-0 bg-background p-2 sm:p-3 rounded border border-green-100 dark:border-green-800">
                            <FormControl>
                              <Checkbox
                                id="text"
                                checked={field.value}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <Label htmlFor="text" className="text-xs sm:text-sm font-medium cursor-pointer leading-tight">Outgoing Text Usage</Label>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="rlhDataUsage"
                        render={({ field }) => (
                          <FormItem className="flex items-center space-x-2 space-y-0 bg-background p-2 sm:p-3 rounded border border-green-100 dark:border-green-800">
                            <FormControl>
                              <Checkbox
                                id="data"
                                checked={field.value}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <Label htmlFor="data" className="text-xs sm:text-sm font-medium cursor-pointer leading-tight">Data Usage</Label>
                          </FormItem>
                        )}
                      />
                    </div>

                    <FormField
                      control={form.control}
                      name="rlhWebhookUrl"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm">Webhook Trigger URL</FormLabel>
                          <FormControl>
                            <Input 
                              placeholder="https://api.example.com/roaming-webhook" 
                              {...field} 
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                )}



                {/* Roaming Country Configuration */}
                <div className="mt-6 space-y-4">
                  <Label className="text-base font-medium">Roaming Coverage</Label>
                  <p className="text-sm text-muted-foreground">Select which countries this roaming configuration applies to</p>

                  <FormField
                    control={form.control}
                    name="roamingCoverage"
                    render={({ field }) => (
                      <FormItem>
                        <FormControl>
                          <RadioGroup
                            onValueChange={field.onChange}
                            value={field.value || 'specificCountries'}
                            className="space-y-4"
                          >
                          <div className="flex flex-col sm:flex-row sm:items-start sm:space-x-3 p-3 border rounded-lg bg-background">
                            <RadioGroupItem value="allCountries" id="all-countries" className="mt-1" />
                            <div className="flex-1 space-y-1">
                              <Label htmlFor="all-countries" className="font-medium text-foreground cursor-pointer">
                                Applies to all countries
                              </Label>
                              <p className="text-xs sm:text-sm text-muted-foreground mt-1">
                                This configuration will be used for all supported roaming countries (except Home and blacklisted at org level).{" "}
                                <button
                                  type="button"
                                  hidden={subscriberMode} disabled={subscriberMode} onClick={() => setShowManageCountries(true)}
                                  className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 underline font-medium"
                                  data-testid="link-manage-countries"
                                >
                                  Manage list
                                </button>
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-col sm:flex-row sm:items-start sm:space-x-3 p-3 border rounded-lg bg-background">
                            <RadioGroupItem value="specificCountries" id="specific-countries" className="mt-1" />
                            <div className="flex-1 space-y-1">
                              <Label htmlFor="specific-countries" className="font-medium text-foreground cursor-pointer">
                                Applies to specific list of countries
                              </Label>
                              <p className="text-xs sm:text-sm text-muted-foreground mt-1">
                                Select specific countries where this configuration applies (can include Home country).
                              </p>
                            </div>
                          </div>
                          </RadioGroup>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {form.watch('roamingCoverage') === 'specificCountries' && (
                    <div className="mt-4 p-4 bg-muted rounded-lg space-y-4">
                      <Label className="text-sm font-medium">Select Countries</Label>

                      {/* Country Search Input */}
                      <div className="relative">
                        <Input
                          type="text"
                          placeholder="Start typing to search countries..."
                          value={form.watch('countrySearch') || ''}
                          onChange={(e) => {
                            form.setValue('countrySearch', e.target.value);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const searchValue = form.getValues('countrySearch') || '';
                              const matchingCountries = ROAMING_COUNTRIES.filter(
                                country => country.label.toLowerCase().includes(searchValue.toLowerCase()) &&
                                !includesCountry(form.watch('selectedRoamingCountries'), country.value)
                              );

                              if (matchingCountries.length > 0) {
                                const currentSelected = form.getValues('selectedRoamingCountries') || [];
                                form.setValue('selectedRoamingCountries', [...currentSelected, matchingCountries[0].value]);
                                form.setValue('countrySearch', '');
                              }
                            }
                          }}
                        />

                        {/* Quick suggestions based on search */}
                        {form.watch('countrySearch') && form.watch('countrySearch').length > 0 && (
                          <div className="max-h-32 overflow-y-auto border rounded-md bg-background shadow-lg z-10 absolute w-full mt-1">
                            {ROAMING_COUNTRIES
                              .filter(country => 
                                country.label.toLowerCase().includes((form.watch('countrySearch') || '').toLowerCase()) &&
                                !includesCountry(form.watch('selectedRoamingCountries'), country.value)
                              )
                              .slice(0, 8)
                              .map(country => (
                                <button
                                  key={country.value}
                                  type="button"
                                  onClick={() => {
                                    const currentSelected = form.getValues('selectedRoamingCountries') || [];
                                    form.setValue('selectedRoamingCountries', [...currentSelected, country.value]);
                                    form.setValue('countrySearch', '');
                                  }}
                                  className="w-full text-left px-3 py-2 hover:bg-muted text-sm border-b border-border last:border-b-0"
                                >
                                  {country.label}
                                </button>
                              ))}
                            {ROAMING_COUNTRIES
                              .filter(country => 
                                country.label.toLowerCase().includes((form.watch('countrySearch') || '').toLowerCase()) &&
                                !includesCountry(form.watch('selectedRoamingCountries'), country.value)
                              ).length === 0 && (
                              <div className="px-3 py-2 text-sm text-muted-foreground">
                                No countries found
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Selected Countries Tags */}
                      <div className="space-y-2">
                        <Label className="text-xs font-medium text-foreground">Selected Countries:</Label>
                        <div className="flex flex-wrap gap-2">
                          {(form.watch('selectedRoamingCountries') || []).map((countryCode: string) => {
                            const country = ROAMING_COUNTRIES.find(c => c.value === countryCode);
                            return (
                              <div
                                key={countryCode}
                                className="inline-flex items-center gap-1 px-2 py-1 bg-blue-100 text-blue-800 dark:bg-transparent dark:text-blue-300 dark:border dark:border-blue-700 rounded-md text-xs"
                              >
                                <span>{country?.label || countryCode}</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const currentSelected = form.getValues('selectedRoamingCountries') || [];
                                    form.setValue(
                                      'selectedRoamingCountries',
                                      currentSelected.filter((code: string) => code !== countryCode)
                                    );
                                  }}
                                  className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-200 ml-1"
                                >
                                  ×
                                </button>
                              </div>
                            );
                          })}
                        </div>
                        {(!form.watch('selectedRoamingCountries') || form.watch('selectedRoamingCountries').length === 0) && (
                          <p className="text-xs text-muted-foreground">No countries selected yet</p>
                        )}
                      </div>

                      {/* Quick suggestions based on search */}
                      {form.watch('countrySearch') && form.watch('countrySearch').length > 0 && (
                        <div className="max-h-32 overflow-y-auto border rounded-md bg-background shadow-lg z-10 absolute w-full">
                          {ROAMING_COUNTRIES
                            .filter(country => 
                              country.label.toLowerCase().includes((form.watch('countrySearch') || '').toLowerCase()) &&
                              !includesCountry(form.watch('selectedRoamingCountries'), country.value)
                            )
                            .slice(0, 8)
                            .map(country => (
                              <button
                                key={country.value}
                                type="button"
                                onClick={() => {
                                  const currentSelected = form.getValues('selectedRoamingCountries') || [];
                                  form.setValue('selectedRoamingCountries', [...currentSelected, country.value]);
                                  form.setValue('countrySearch', '');
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-muted text-sm border-b border-border last:border-b-0"
                              >
                                {country.label}
                              </button>
                            ))}
                          {ROAMING_COUNTRIES
                            .filter(country => 
                              country.label.toLowerCase().includes((form.watch('countrySearch') || '').toLowerCase()) &&
                              !includesCountry(form.watch('selectedRoamingCountries'), country.value)
                            ).length === 0 && (
                            <div className="px-3 py-2 text-sm text-muted-foreground">
                              No countries found
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* World Map */}
        <WorldMap />

        {/* Satellite Connectivity */}
        <ReadOnlyFieldset>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Satellite className="w-5 h-5 text-purple-500" />
              Satellite Connectivity
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <FormField
              control={form.control}
              name="enableSatellite"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                  <div className="space-y-0.5">
                    <FormLabel className="text-base">Enable Satellite Connectivity</FormLabel>
                    <p className="text-sm text-muted-foreground">
                      Allow Direct-to-Cell (D2C) satellite connectivity for areas without cellular coverage.
                    </p>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      data-testid="switch-satellite"
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            {form.watch('enableSatellite') && (
              <div className="space-y-6 bg-purple-50 dark:bg-transparent dark:border dark:border-purple-800 rounded-lg p-6">
                {/* Globe Visualization */}
                <div className="flex items-center justify-center py-4">
                  <div className="relative">
                    <Globe className="w-24 h-24 text-purple-600 dark:text-purple-400 animate-pulse" />
                    <Satellite className="w-8 h-8 text-purple-800 dark:text-purple-300 absolute -top-2 -right-2 animate-bounce" />
                  </div>
                </div>

                <div className="text-center mb-6">
                  <h4 className="text-lg font-semibold text-purple-800 dark:text-purple-200 mb-2">Direct-to-Cell (D2C) Technology</h4>
                  <p className="text-sm text-purple-600 dark:text-purple-300">
                    Connect directly to satellites when cellular towers are unavailable. Perfect for remote areas, emergencies, and outdoor adventures.
                  </p>
                </div>

                {/* Free Tier Features */}
                <Card className="bg-green-50 border-green-200 dark:bg-transparent dark:border-green-800">
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-green-800 dark:text-green-200">
                      <Shield className="w-5 h-5" />
                      Basic Satellite Service
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="flex items-start space-x-3">
                        <div className="w-8 h-8 bg-green-100 dark:bg-transparent dark:border dark:border-green-700 rounded-full flex items-center justify-center flex-shrink-0">
                          <MessageSquare className="w-4 h-4 text-green-600 dark:text-green-400" />
                        </div>
                        <div>
                          <h5 className="font-medium text-green-800 dark:text-green-200">Emergency Texting</h5>
                          <p className="text-sm text-green-600 dark:text-green-300">
                            Send and receive critical text messages via satellite connection at no additional cost.
                          </p>
                        </div>
                      </div>

                      <div className="flex items-start space-x-3">
                        <div className="w-8 h-8 bg-green-100 dark:bg-transparent dark:border dark:border-green-700 rounded-full flex items-center justify-center flex-shrink-0">
                          <Phone className="w-4 h-4 text-green-600 dark:text-green-400" />
                        </div>
                        <div>
                          <h5 className="font-medium text-green-800 dark:text-green-200">Emergency Calling</h5>
                          <p className="text-sm text-green-600 dark:text-green-300">
                            Make emergency calls to local services and contacts when cellular coverage is unavailable.
                          </p>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Premium Tier Configuration */}
                <Card className="bg-amber-50 border-amber-200 dark:bg-transparent dark:border-amber-800">
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-amber-800 dark:text-amber-200">
                      <Crown className="w-5 h-5" />
                      Premium Satellite Service
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <p className="text-sm text-amber-700 dark:text-amber-300 mb-4">
                      Full satellite connectivity requires Premium for unrestricted usage.
                    </p>

                    <FormField
                      control={form.control}
                      name="satellitePremiumRequired"
                      render={({ field }) => (
                        <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4 bg-background">
                          <div className="space-y-0.5">
                            <FormLabel className="text-base">Premium</FormLabel>
                            <p className="text-sm text-muted-foreground">
                              Users must have active wireless service to use the satellite service.
                            </p>
                          </div>
                          <FormControl>
                            <Switch
                              checked={field.value !== false}
                              onCheckedChange={field.onChange}
                              data-testid="switch-satellite-premium"
                            />
                          </FormControl>
                        </FormItem>
                      )}
                    />

                    {/* Premium Features */}
                    <div className="mt-4 space-y-3">
                      <h6 className="font-medium text-amber-800 dark:text-amber-200">Premium Features Include:</h6>
                      <div className="grid grid-cols-1 gap-3">
                        <div className="flex items-center space-x-2 text-sm text-amber-700 dark:text-amber-300">
                          <div className="w-2 h-2 bg-amber-400 rounded-full"></div>
                          <span>Unlimited satellite texting and calling</span>
                        </div>
                        <div className="flex items-center space-x-2 text-sm text-amber-700 dark:text-amber-300">
                          <div className="w-2 h-2 bg-amber-400 rounded-full"></div>
                          <span>High-priority satellite network access</span>
                        </div>
                        <div className="flex items-center space-x-2 text-sm text-amber-700 dark:text-amber-300">
                          <div className="w-2 h-2 bg-amber-400 rounded-full"></div>
                          <span>Satellite data for maps and basic browsing</span>
                        </div>
                        <div className="flex items-center space-x-2 text-sm text-amber-700 dark:text-amber-300">
                          <div className="w-2 h-2 bg-amber-400 rounded-full"></div>
                          <span>24/7 satellite connectivity support</span>
                        </div>
                      </div>
                    </div>

                    {/* Premium Pricing Configuration */}
                    <div className="mt-6 p-4 bg-background rounded-lg border border-amber-200 dark:border-amber-800">
                      <h6 className="font-medium text-amber-800 dark:text-amber-200 mb-3">Premium Service Pricing</h6>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <FormField
                          control={form.control}
                          name="satellitePremiumPrice"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-sm">Monthly Premium Cost</FormLabel>
                              <FormControl>
                                <div className="relative">
                                  <DollarSign className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                                  <Input
                                    type="number"
                                    step="0.01"
                                    placeholder="29.99"
                                    className="pl-9"
                                    {...field}
                                    data-testid="input-satellite-price"
                                  />
                                </div>
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="satelliteDataAllowance"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-sm">Satellite Data Allowance (GB)</FormLabel>
                              <FormControl>
                                <Input
                                  type="number"
                                  placeholder="5"
                                  {...field}
                                  data-testid="input-satellite-data"
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}
          </CardContent>
        </Card>
        </ReadOnlyFieldset>
      </div>



      {!subscriberMode && <>
      <TemplateSelector
        key={showTemplateSelector ? "open" : "closed"}
        open={showTemplateSelector}
        onOpenChange={setShowTemplateSelector}
      />

      <ManageSupportedCountriesDialog
        open={showManageCountries}
        onOpenChange={setShowManageCountries}
      />

      </>}
      <USCoverageMap
        open={showCoverageMap}
        onOpenChange={setShowCoverageMap}
        country={form.watch('country') || 'United States'}
      />

      {/* Navigation Buttons */}
      <StepNavigationButtons 
        currentStep={1} 
        onNextBeforeNavigate={validateBeforeNext}
      />
    </div>
  );
}

function AISetupButton() {
  const form = useFormContext();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [isGenerating, setIsGenerating] = useState(false);
  const [extras, setExtras] = useState<Array<Record<string, any>>>([]);

  const applyPlanToForm = (plan: Record<string, any>) => {
    Object.keys(plan).forEach((key) => {
      const value = plan[key];
      if (value !== undefined && value !== null) {
        form.setValue(key, value, { shouldDirty: true, shouldValidate: false });
      }
    });
  };

  const generatePlanWithAI = async () => {
    setIsGenerating(true);
    setExtras([]);

    try {
      const description = form.getValues('description');

      const response = await fetch('/api/ai/generate-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description }),
      });

      let body: any = null;
      try { body = await response.json(); } catch {}

      if (!response.ok) {
        const message = body?.error || `Failed to generate plan (HTTP ${response.status})`;
        throw new Error(message);
      }

      // Accept both the new { plans: [...] } shape and a legacy flat object.
      const plans: Array<Record<string, any>> = Array.isArray(body?.plans)
        ? body.plans
        : body && typeof body === 'object'
          ? [body]
          : [];

      if (plans.length === 0) {
        throw new Error('AI did not return any plans.');
      }

      applyPlanToForm(plans[0]);
      setExtras(plans.slice(1));

      const extraCount = plans.length - 1;
      const urlNote = body?.urlError ? ` (URL skipped: ${body.urlError})` : '';
      toast({
        title: 'AI Plan Generated!',
        description: extraCount > 0
          ? `Primary plan applied. ${extraCount} companion plan${extraCount === 1 ? '' : 's'} suggested below.${urlNote}`
          : `Plan configured. Review and adjust as needed.${urlNote}`,
      });
    } catch (error) {
      console.error('Error generating plan:', error);
      toast({
        title: 'Generation Failed',
        description: error instanceof Error ? error.message : 'Unable to generate plan. Please try again.',
        variant: 'destructive',
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const createCompanionPlan = (plan: Record<string, any>) => {
    // Reuse the existing template-prefill handoff: Step1 reads
    // `edit_template_data` on mount and applies it to a fresh form.
    try {
      sessionStorage.removeItem('plan_wizard_draft');
      sessionStorage.setItem('edit_template_data', JSON.stringify(plan));
    } catch (e) {
      console.error('Failed to stash companion plan in sessionStorage', e);
    }
    setLocation('/create-plan');
  };

  return (
    <div className="flex flex-col gap-2 w-full">
      <Button
        type="button"
        variant="default"
        size="sm"
        className="text-xs bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-700 hover:to-blue-700 w-fit"
        onClick={generatePlanWithAI}
        disabled={isGenerating}
        data-testid="button-ai-plan-setup"
      >
        <Sparkles className="w-3 h-3 mr-1" />
        {isGenerating ? 'Generating...' : 'AI Plan Setup'}
      </Button>

      {extras.length > 0 && (
        <Card className="mt-2 border-purple-200 dark:border-purple-900" data-testid="card-ai-companion-plans">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5 text-purple-600" />
                Suggested companion plans
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0"
                onClick={() => setExtras([])}
                aria-label="Dismiss suggestions"
              >
                <X className="w-3.5 h-3.5" />
              </Button>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {extras.map((plan, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between gap-3 rounded-md border p-2"
                data-testid={`companion-plan-${idx}`}
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm truncate">{plan.name || `Companion plan ${idx + 1}`}</span>
                    {plan.planClass && (
                      <Badge variant={plan.planClass === 'Booster' ? 'secondary' : 'outline'} className="text-[10px]">
                        {plan.planClass}
                      </Badge>
                    )}
                    {plan.price && (
                      <span className="text-xs text-muted-foreground">
                        {plan.currency || 'USD'} {plan.price}
                      </span>
                    )}
                  </div>
                  {plan.description && (
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{plan.description}</p>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="text-xs shrink-0"
                  onClick={() => createCompanionPlan(plan)}
                  data-testid={`button-create-companion-${idx}`}
                >
                  <Plus className="w-3 h-3 mr-1" />
                  Create this plan
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
// Task #136 — Owning brand picker. The brand chosen here narrows the
// Service Profile picker below to the brand's contract-permitted profiles.
// Brand is optional (legacy / global plans don't need a brand), but if set
// the server enforces the brand <-> service-profile constraint on save.
const NO_BRAND_VALUE = "__no_brand__";
function BrandPicker() {
  const form = useFormContext();
  const { data: brands = [], isLoading } = useQuery<Brand[]>({
    queryKey: ["/api/admin/brands"],
  });

  const activeBrands = brands.filter((b) => b.status !== "inactive" && b.status !== "suspended");

  return (
    <FormField
      control={form.control}
      name="brandId"
      render={({ field }) => (
        <FormItem>
          <FormLabel className="flex items-center gap-2">
            Owning Brand
            <Tooltip>
              <TooltipTrigger>
                <HelpCircle className="w-4 h-4 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipContent>
                <p className="max-w-xs">
                  Optional. Pick the brand that will offer this plan to narrow
                  the Service Profile picker to profiles permitted by the
                  brand's wholesale contracts. Leave unset for global / cross-brand plans.
                </p>
              </TooltipContent>
            </Tooltip>
          </FormLabel>
          <FormControl>
            <Select
              value={field.value ?? NO_BRAND_VALUE}
              onValueChange={(v) => {
                const next = v === NO_BRAND_VALUE ? null : v;
                field.onChange(next);
                // Changing the brand can invalidate the previously chosen profile.
                // Clear it so the user is forced to pick from the new allowed set.
                if (next !== field.value) {
                  form.setValue("serviceProfileId", "", { shouldValidate: true });
                }
              }}
              disabled={isLoading || activeBrands.length === 0}
            >
              <SelectTrigger data-testid="select-owning-brand">
                <SelectValue
                  placeholder={
                    isLoading
                      ? "Loading brands…"
                      : activeBrands.length === 0
                      ? "No brands available"
                      : "Select a brand (optional)…"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_BRAND_VALUE} data-testid="option-brand-none">
                  <span className="text-muted-foreground">No brand (global)</span>
                </SelectItem>
                {activeBrands
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((b) => (
                    <SelectItem key={b.id} value={b.id} data-testid={`option-brand-${b.id}`}>
                      {b.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

type BrandAllowedProfilesResponse = {
  allowedIds: string[];
  allowedByContracts: string[];
};

function ServiceProfilePicker() {
  const form = useFormContext();
  const { data: profiles = [], isLoading } = useQuery<ServiceProfile[]>({
    // Slim, auth-only catalog of active profiles. The Owner-only admin catalog
    // (/api/admin/service-profiles) would 403 for non-owner staff editing plans.
    queryKey: ["/api/service-profiles"],
  });

  const brandId = (form.watch("brandId") as string | null | undefined) || null;

  // Task #136 — when the plan has an owning brand, fetch the brand's allowed
  // profile list (intersection of brand-allowed and contract-permitted).
  const { data: brandAllowed, isLoading: isBrandAllowedLoading } =
    useQuery<BrandAllowedProfilesResponse>({
      queryKey: ["/api/admin/brands", brandId, "service-profiles"],
      queryFn: async () => {
        const res = await fetch(`/api/admin/brands/${brandId}/service-profiles`, {
          credentials: "include",
        });
        if (!res.ok) throw new Error("Failed to load brand-allowed profiles");
        return res.json();
      },
      enabled: !!brandId,
    });

  const value = form.watch("serviceProfileId") as string | null | undefined;
  const activeProfiles = profiles.filter((p) => p.isActive);

  // Compute the allowed set when a brand is chosen: intersection of the
  // brand-allowed list and the contract-permitted list. Without a brand the
  // picker behaves as before (all active profiles).
  const allowedByBrand = brandId
    ? new Set(
        (brandAllowed?.allowedIds ?? []).filter((id) =>
          (brandAllowed?.allowedByContracts ?? []).includes(id),
        ),
      )
    : null;

  const visibleProfiles = allowedByBrand
    ? activeProfiles.filter((p) => allowedByBrand.has(p.id))
    : activeProfiles;

  // If the brand changes such that the currently-selected profile is no
  // longer permitted, clear the selection so the user must pick a valid one.
  useEffect(() => {
    if (!brandId || !brandAllowed) return;
    if (value && !allowedByBrand?.has(value)) {
      form.setValue("serviceProfileId", "", { shouldValidate: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandId, brandAllowed]);

  const loading = isLoading || (!!brandId && isBrandAllowedLoading);
  const hasNoOptions = !loading && visibleProfiles.length === 0;

  return (
    <FormField
      control={form.control}
      name="serviceProfileId"
      rules={{ required: "Service Profile is required for every plan" }}
      render={({ field }) => (
        <FormItem>
          <FormLabel className="flex items-center gap-2">
            <Shield className="w-4 h-4" />
            Service Profile <span className="text-destructive">*</span>
            <Tooltip>
              <TooltipTrigger>
                <HelpCircle className="w-4 h-4 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipContent>
                <p className="max-w-xs">
                  Every plan must be tagged with exactly one Dot Service Profile.
                  Plans sharing the same profile can change between each other
                  without Dot reprovisioning the SIM.
                </p>
              </TooltipContent>
            </Tooltip>
          </FormLabel>
          <FormControl>
            <Select
              value={field.value ?? ""}
              onValueChange={(v) => field.onChange(v)}
              disabled={loading || hasNoOptions}
            >
              <SelectTrigger data-testid="select-service-profile">
                <SelectValue
                  placeholder={
                    loading
                      ? "Loading profiles..."
                      : hasNoOptions
                      ? brandId
                        ? "No profiles permitted by this brand's contracts"
                        : "No active service profiles available"
                      : "Select a service profile…"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {visibleProfiles
                  .sort((a, b) => `${a.country} ${a.name}`.localeCompare(`${b.country} ${b.name}`))
                  .map((p) => (
                    <SelectItem key={p.id} value={p.id} data-testid={`option-profile-${p.code}`}>
                      <span className="flex items-center gap-2">
                        <Badge variant="outline" className="text-[10px] py-0">{p.country}</Badge>
                        {p.name}
                        <span className="text-xs text-muted-foreground">({p.simType})</span>
                      </span>
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </FormControl>
          {brandId && !loading && (
            <p className="text-xs text-muted-foreground mt-1">
              {hasNoOptions
                ? "This brand's wholesale contracts don't permit any active profiles. Update the brand's allowed profiles or its contract before picking one here."
                : `Showing ${visibleProfiles.length} of ${activeProfiles.length} profile${activeProfiles.length === 1 ? "" : "s"} permitted by this brand's contracts.`}
            </p>
          )}
          {value && profiles.length > 0 && (() => {
            const sel = profiles.find((p) => p.id === value);
            return sel ? (
              <p className="text-xs text-muted-foreground mt-1">
                Code <span className="font-mono">{sel.code}</span> · {sel.category} · {sel.simType}
              </p>
            ) : null;
          })()}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
