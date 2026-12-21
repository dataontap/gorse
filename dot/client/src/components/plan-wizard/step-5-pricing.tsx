import { useFormContext } from "react-hook-form";
import { useEffect, useState, useMemo } from "react";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Switch } from "@/components/ui/switch";
import { usePlanWizard } from "@/hooks/use-plan-wizard";
import { CHANNELS } from "@/lib/constants";
import { DollarSign, Settings, User, Code, Globe, Info, Shield, Phone, Calculator, ChevronDown, ChevronUp, AlertTriangle, HelpCircle } from "lucide-react";
import StepNavigationButtons from "./step-navigation-buttons";
import { ReadOnlyFieldset } from "./wizard-readonly-context";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/hooks/use-toast";
import { useQuery } from "@tanstack/react-query";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

export default function Step5Pricing() {
  const form = useFormContext();
  const { nextStep, prevStep } = usePlanWizard();
  const { toast } = useToast();
  const [taxEstimateOpen, setTaxEstimateOpen] = useState(false);

  // Watch telecom taxes included and tax estimation fields
  const telecomTaxesIncluded = form.watch('telecomTaxesIncluded');
  const taxEstimationState = form.watch('taxEstimationState');
  const price = form.watch('price');

  const dataArpuPercent = form.watch('dataArpuPercent') ?? 0;
  const accessArpuPercent = form.watch('accessArpuPercent') ?? 0;
  const voiceArpuPercent = form.watch('voiceArpuPercent') ?? 0;
  const ildVoiceArpuPercent = form.watch('ildVoiceArpuPercent') ?? 0;
  const smsArpuPercent = form.watch('smsArpuPercent') ?? 0;

  // Calculate tax estimate locally
  const { data: taxEstimate, isLoading: taxEstimateLoading, refetch: refetchTax, isError: taxEstimateError, error: taxError } = useQuery({
    queryKey: ['/api/tax/calculate', taxEstimationState, price, dataArpuPercent, accessArpuPercent, voiceArpuPercent, ildVoiceArpuPercent, smsArpuPercent],
    queryFn: async () => {
      const arpuValue = price ? parseFloat(price) : 0;
      if (!taxEstimationState || arpuValue <= 0) {
        return null;
      }
      const response = await fetch('/api/tax/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: taxEstimationState,
          arpu: arpuValue,
          dataArpuPercent,
          accessArpuPercent,
          voiceArpuPercent,
          ildVoiceArpuPercent,
          smsArpuPercent,
        }),
      });
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to calculate tax');
      }
      return response.json();
    },
    enabled: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  // Fetch states for the dropdown
  const { data: statesData } = useQuery<{ states: string[] }>({
    queryKey: ['/api/tax/states'],
  });

  // Fetch benchmark data for comparison
  const { data: taxBenchmarks } = useQuery({
    queryKey: ['/api/tax/estimations'],
    enabled: !!taxEstimate,
  });

  const taxComparison = useMemo(() => {
    if (!taxEstimate || !taxBenchmarks || !Array.isArray(taxBenchmarks)) return null;
    
    // Filter benchmarks for similar ARPU (within 20%)
    const similarBenchmarks = taxBenchmarks.filter((b: any) => {
      const bArpu = parseFloat(b.arpu);
      const currentArpu = parseFloat(price);
      return Math.abs(bArpu - currentArpu) / currentArpu < 0.2;
    });

    if (similarBenchmarks.length < 3) return null;

    const currentRate = parseFloat(taxEstimate.effectiveTaxRate);
    const rates = similarBenchmarks.map((b: any) => parseFloat(b.effectiveTaxRate));
    const avgRate = rates.reduce((a, b) => a + b, 0) / rates.length;
    
    // Find state with minimum tax
    const minTaxEntry = similarBenchmarks.reduce((min: any, curr: any) => 
      parseFloat(curr.effectiveTaxRate) < parseFloat(min.effectiveTaxRate) ? curr : min
    , similarBenchmarks[0]);

    return {
      isHigh: currentRate > avgRate * 1.1,
      isLow: currentRate < avgRate * 0.9,
      avgRate,
      minState: minTaxEntry.state,
      minRate: parseFloat(minTaxEntry.effectiveTaxRate)
    };
  }, [taxEstimate, taxBenchmarks, price]);

  // Tax calculation now only fires when the user explicitly clicks the
  // Calculate button.  ARPU split edits are deliberately not watched; the
  // tax query will not refetch on them.  The Calculate button calls
  // refetchTax directly.

  // Calculate total ARPU split percentage
  const totalArpuPercent = useMemo(() => {
    return dataArpuPercent + accessArpuPercent + voiceArpuPercent + ildVoiceArpuPercent + smsArpuPercent;
  }, [dataArpuPercent, accessArpuPercent, voiceArpuPercent, ildVoiceArpuPercent, smsArpuPercent]);

  // Validation function for navigation buttons
  const validateBeforeNext = async () => {
    const isValid = await form.trigger(['price']);
    const totalTax = (form.getValues("dataTaxPercent") || 0) + 
                    (form.getValues("accessTaxPercent") || 0) + 
                    (form.getValues("voiceTaxPercent") || 0) + 
                    (form.getValues("smsTaxPercent") || 0) + 
                    (form.getValues("iddTaxPercent") || 0);
    
    if (totalTax !== 100) {
      toast({
        title: "Invalid Tax Allocation",
        description: `Total tax allocation must be exactly 100%. Current: ${totalTax}%`,
        variant: "destructive",
      });
      return false;
    }
    
    // Validate ARPU split totals 100% if tax estimator is being used
    if (!form.getValues("telecomTaxesIncluded") && form.getValues("taxEstimationState")) {
      const currentTotal = (form.getValues("dataArpuPercent") ?? 0) + 
                          (form.getValues("accessArpuPercent") ?? 0) + 
                          (form.getValues("voiceArpuPercent") ?? 0) + 
                          (form.getValues("ildVoiceArpuPercent") ?? 0) + 
                          (form.getValues("smsArpuPercent") ?? 0);
      if (currentTotal !== 100) {
        toast({
          title: "Invalid ARPU Split",
          description: `ARPU split must total exactly 100% before submitting. Current: ${currentTotal}%`,
          variant: "destructive",
        });
        return false;
      }
    }
    return isValid;
  };

  const selectedChannels = form.watch('channels') || [];
  const selectedCountry = form.watch('country');
  const kycRequired = form.watch('kycRequired');
  const enableShortcodes = form.watch('enableShortcodes');

  // Set default values for shortcodes when enabled
  useEffect(() => {
    if (enableShortcodes) {
      if (!form.getValues('shortcode611')) form.setValue('shortcode611', '');
      if (!form.getValues('shortcode411')) form.setValue('shortcode411', '');
      if (!form.getValues('shortcode311')) form.setValue('shortcode311', '');
      if (!form.getValues('shortcode988')) form.setValue('shortcode988', '');
    }
  }, [enableShortcodes, form]);

  // Auto-enable KYC when Mexico is selected as home country
  useEffect(() => {
    if (selectedCountry === 'Mexico') {
      form.setValue('kycRequired', true);
      form.setValue('kycRealNameRequired', true);
      form.setValue('kycVerifiedIdRequired', true);
      form.setValue('kycVerifiedAddressRequired', true);
    }
  }, [selectedCountry, form]);

  const kycVerifyBiometrics = form.watch('kycVerifyBiometrics');
  const kycEsimAuthenticate = form.watch('kycEsimAuthenticate');
  const kycRegisterNfcCard = form.watch('kycRegisterNfcCard');

  const getChannelIcon = (channelValue: string) => {
    switch (channelValue) {
      case 'SellerApp':
        return <User className="w-4 h-4" />;
      case 'BrandAPI':
        return <Code className="w-4 h-4" />;
      case 'PORTAL':
        return <Globe className="w-4 h-4" />;
      default:
        return <Settings className="w-4 h-4" />;
    }
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-8">
      <div className="mb-8">
        <h2 className="text-2xl font-semibold text-foreground mb-2">Step 5 of 6: Pricing & Distribution</h2>
        <p className="text-muted-foreground">Configure pricing, tax allocation, and distribution channels.</p>
      </div>
      <ReadOnlyFieldset className="space-y-8">

      {/* Pricing */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <DollarSign className="w-5 h-5 text-primary" />
            Pricing Configuration
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="w-full">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
              <FormField
                control={form.control}
                name="currency"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-sm font-medium">Currency</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="USD" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="USD">USD</SelectItem>
                        <SelectItem value="EUR">EUR</SelectItem>
                        <SelectItem value="GBP">GBP</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="price"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-sm font-medium">Price (sales tax not included)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        max="999.99"
                        placeholder="0.00"
                        {...field}
                        onChange={(e) => field.onChange(e.target.value)}
                        className="w-full"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="promotion"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-sm font-medium">Add promotion?</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select promotion" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="none">No promotion</SelectItem>
                        <SelectItem value="firstMonthFree">
                          <div>
                            <div className="font-medium">1st month free</div>
                            <div className="text-sm text-muted-foreground">(can only be used once by lineID)</div>
                          </div>
                        </SelectItem>
                        <SelectItem value="secondMonthFree">
                          <div>
                            <div className="font-medium">2nd month free</div>
                            <div className="text-sm text-muted-foreground">(can only be used once by lineID)</div>
                          </div>
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
          </div>

          {/* Tax Allocation */}
          <div className="bg-muted rounded-lg p-4">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <h4 className="font-medium text-foreground">Tax allocation</h4>
                <HelpCircle 
                  className="h-4 w-4 text-blue-500 cursor-pointer hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors" 
                  onClick={() => {
                    const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                    if (pill) pill.click();
                    setTimeout(() => {
                      const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                      if (textarea) {
                        textarea.value = "What is Tax Allocation in Dot plans and how should I distribute percentages across services?";
                        const event = new Event('input', { bubbles: true });
                        textarea.dispatchEvent(event);
                      }
                    }, 500);
                  }}
                />
              </div>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="sm" className="p-2">
                      <Info className="w-4 h-4 text-muted-foreground" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    <div className="space-y-2">
                      <p>• Data only plans are telecom tax free (sales taxes still apply)</p>
                      <p>• Smartphone plans incur average $3/mo in telecom tax active MDN dependent</p>
                    </div>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            <p className="text-sm text-muted-foreground mb-4">Define the tax percentage you want to assign to each service for US tax compliance</p>

            <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
              <div className="border-r border-border pr-3 last:border-r-0 last:pr-0">
                <Label className="text-sm text-muted-foreground">Data</Label>
                <FormField
                  control={form.control}
                  name="dataTaxPercent"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center space-x-1">
                        <FormControl>
                          <Input
                            type="number"
                            placeholder="40"
                            {...field}
                            value={field.value ?? 40}
                            onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                            className="w-full max-w-[80px]"
                          />
                        </FormControl>
                        <span className="text-sm text-muted-foreground">%</span>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="border-r border-border pr-3 last:border-r-0 last:pr-0">
                <Label className="text-sm text-muted-foreground">Access</Label>
                <FormField
                  control={form.control}
                  name="accessTaxPercent"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center space-x-1">
                        <FormControl>
                          <Input
                            type="number"
                            placeholder="30"
                            {...field}
                            onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                            className="w-full max-w-[80px]"
                          />
                        </FormControl>
                        <span className="text-sm text-muted-foreground">%</span>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="border-r border-border pr-3 last:border-r-0 last:pr-0">
                <Label className="text-sm text-muted-foreground">Voice</Label>
                <FormField
                  control={form.control}
                  name="voiceTaxPercent"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center space-x-1">
                        <FormControl>
                          <Input
                            type="number"
                            placeholder="15"
                            {...field}
                            onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                            className="w-full max-w-[80px]"
                          />
                        </FormControl>
                        <span className="text-sm text-muted-foreground">%</span>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="border-r border-border pr-3 last:border-r-0 last:pr-0">
                <Label className="text-sm text-muted-foreground">SMS</Label>
                <FormField
                  control={form.control}
                  name="smsTaxPercent"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center space-x-1">
                        <FormControl>
                          <Input
                            type="number"
                            placeholder="10"
                            {...field}
                            onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                            className="w-full max-w-[80px]"
                          />
                        </FormControl>
                        <span className="text-sm text-muted-foreground">%</span>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="border-r border-border pr-3 last:border-r-0 last:pr-0">
                <Label className="text-sm text-muted-foreground">ILD</Label>
                <FormField
                  control={form.control}
                  name="iddTaxPercent"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center space-x-1">
                        <FormControl>
                          <Input
                            type="number"
                            placeholder="5"
                            {...field}
                            onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                            className="w-full max-w-[80px]"
                          />
                        </FormControl>
                        <span className="text-sm text-muted-foreground">%</span>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </div>
          </div>

          {(form.watch("dataTaxPercent") || 0) + 
            (form.watch("accessTaxPercent") || 0) + 
            (form.watch("voiceTaxPercent") || 0) + 
            (form.watch("smsTaxPercent") || 0) + 
            (form.watch("iddTaxPercent") || 0) !== 100 && (
            <p className="text-[10px] text-destructive font-medium mt-2">
              Total tax allocation must equal 100% (Current: {(form.watch("dataTaxPercent") || 0) + 
                (form.watch("accessTaxPercent") || 0) + 
                (form.watch("voiceTaxPercent") || 0) + 
                (form.watch("smsTaxPercent") || 0) + 
                (form.watch("iddTaxPercent") || 0)}%)
            </p>
          )}

          <FormField
            control={form.control}
            name="telecomTaxesIncluded"
            render={({ field }) => (
              <FormItem className="flex flex-row items-start space-x-3 space-y-0 mt-4">
                <FormControl>
                  <Checkbox
                    checked={field.value ?? false}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
                <div className="space-y-1 leading-none">
                  <FormLabel className="text-sm font-medium">
                    Telecom taxes included
                  </FormLabel>
                  <p className="text-xs text-muted-foreground">
                    The price already includes telecom taxes
                  </p>
                </div>
              </FormItem>
            )}
          />

          {/* Tax Estimation Section - Shows when telecom taxes NOT included */}
          {!telecomTaxesIncluded && (
            <div className="mt-6 border rounded-lg p-4 bg-blue-50 dark:bg-transparent dark:border-blue-800">
              <Collapsible open={taxEstimateOpen} onOpenChange={setTaxEstimateOpen}>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" className="w-full flex items-center justify-between p-0 h-auto hover:bg-transparent">
                    <div className="flex items-center gap-2">
                      <Calculator className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                      <span className="font-medium text-blue-900 dark:text-blue-200">Communication Tax Estimator</span>
                    </div>
                    {taxEstimateOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="mt-4 space-y-4">
                  {/* State Selector */}
                  <FormField
                    control={form.control}
                    name="taxEstimationState"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-medium">Select State</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value || ''}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Select a US state for tax calculation" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {statesData?.states?.map((state) => (
                              <SelectItem key={state} value={state}>{state}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* ARPU Split Section */}
                  <div className="bg-background rounded-lg p-4 border">
                    <div className="flex items-center justify-between mb-3">
                      <h4 className="font-medium text-foreground">ARPU Split</h4>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button variant="ghost" size="sm" className="p-1">
                              <Info className="w-4 h-4 text-muted-foreground" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-xs">
                            <div className="space-y-1 text-sm">
                              <p><strong>Data & SMS:</strong> Non-taxed services</p>
                              <p><strong>Access, Voice, ILD Voice:</strong> Taxable services</p>
                              <p>Total must equal 100%</p>
                            </div>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </div>
                    <p className="text-xs text-muted-foreground mb-2">Define how your ARPU is split across services (must total 100%)</p>
                    <div className="p-2 mb-4 bg-blue-50/50 dark:bg-transparent border border-blue-100 dark:border-blue-800 rounded text-[10px] text-blue-800 dark:text-blue-200 italic space-y-2">
                      <p>
                        <strong>Important note:</strong> Internet access is not charged with any extra tax nationally at the moment. Plans without a voice component do not incur additional communication taxes.
                      </p>
                      {(!form.watch('voiceArpuPercent') && !form.watch('ildVoiceArpuPercent')) && (
                        <div className="flex items-start gap-1.5 p-1.5 bg-amber-50 dark:bg-transparent border border-amber-200 dark:border-amber-800 rounded text-amber-900 dark:text-amber-200 not-italic">
                          <AlertTriangle className="w-3 h-3 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                          <p>
                            <strong>911 Availability:</strong> While this plan has $0 communication taxes (no voice component), emergency 911 services are still available on any device sold in the state, regardless of SIM status.
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                      <div>
                        <Label className="text-xs text-muted-foreground">Data (non-taxed)</Label>
                        <FormField
                          control={form.control}
                          name="dataArpuPercent"
                          render={({ field }) => (
                            <FormItem>
                              <div className="flex items-center space-x-1">
                                <FormControl>
                                  <Input
                                    type="number"
                                    min={0}
                                    max={100}
                                    {...field}
                                    value={field.value ?? 40}
                                    onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                                    className="w-full"
                                  />
                                </FormControl>
                                <span className="text-sm text-muted-foreground">%</span>
                              </div>
                            </FormItem>
                          )}
                        />
                      </div>

                      <div>
                        <Label className="text-xs text-muted-foreground">Access</Label>
                        <FormField
                          control={form.control}
                          name="accessArpuPercent"
                          render={({ field }) => (
                            <FormItem>
                              <div className="flex items-center space-x-1">
                                <FormControl>
                                  <Input
                                    type="number"
                                    min={0}
                                    max={100}
                                    {...field}
                                    value={field.value ?? 30}
                                    onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                                    className="w-full"
                                  />
                                </FormControl>
                                <span className="text-sm text-muted-foreground">%</span>
                              </div>
                            </FormItem>
                          )}
                        />
                      </div>

                      <div>
                        <Label className="text-xs text-muted-foreground">Voice</Label>
                        <FormField
                          control={form.control}
                          name="voiceArpuPercent"
                          render={({ field }) => (
                            <FormItem>
                              <div className="flex items-center space-x-1">
                                <FormControl>
                                  <Input
                                    type="number"
                                    min={0}
                                    max={100}
                                    {...field}
                                    value={field.value ?? 15}
                                    onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                                    className="w-full"
                                  />
                                </FormControl>
                                <span className="text-sm text-muted-foreground">%</span>
                              </div>
                            </FormItem>
                          )}
                        />
                      </div>

                      <div>
                        <Label className="text-xs text-muted-foreground">ILD Voice</Label>
                        <FormField
                          control={form.control}
                          name="ildVoiceArpuPercent"
                          render={({ field }) => (
                            <FormItem>
                              <div className="flex items-center space-x-1">
                                <FormControl>
                                  <Input
                                    type="number"
                                    min={0}
                                    max={100}
                                    {...field}
                                    value={field.value ?? 5}
                                    onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                                    className="w-full"
                                  />
                                </FormControl>
                                <span className="text-sm text-muted-foreground">%</span>
                              </div>
                            </FormItem>
                          )}
                        />
                      </div>

                      <div>
                        <Label className="text-xs text-muted-foreground">SMS (non-taxed)</Label>
                        <FormField
                          control={form.control}
                          name="smsArpuPercent"
                          render={({ field }) => (
                            <FormItem>
                              <div className="flex items-center space-x-1">
                                <FormControl>
                                  <Input
                                    type="number"
                                    min={0}
                                    max={100}
                                    {...field}
                                    value={field.value ?? 10}
                                    onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                                    className="w-full"
                                  />
                                </FormControl>
                                <span className="text-sm text-muted-foreground">%</span>
                              </div>
                            </FormItem>
                          )}
                        />
                      </div>
                    </div>

                  </div>

                  {/* Tax Estimate Results */}
                  {taxEstimationState && price && parseFloat(price) > 0 && (
                    <div className="bg-background rounded-lg p-4 border relative">
                      <div className="flex items-center justify-between mb-3">
                        <h4 className="font-medium text-foreground flex items-center gap-2">
                          <DollarSign className="w-4 h-4 text-green-600" />
                          Estimated Communication Tax for {taxEstimationState}
                        </h4>
                        <Button 
                          variant="ghost" 
                          size="sm" 
                          className="h-8 px-2 text-blue-600 hover:text-blue-800 hover:bg-blue-50 dark:text-blue-400 dark:hover:text-blue-200 dark:hover:bg-blue-950/40"
                          onClick={() => {
                            if (totalArpuPercent !== 100) {
                              toast({
                                title: "Invalid ARPU Split",
                                description: `Total ARPU split must equal 100% before calculating. Current: ${totalArpuPercent}%`,
                                variant: "destructive",
                              });
                              return;
                            }
                            refetchTax();
                          }}
                          disabled={taxEstimateLoading}
                        >
                          <Calculator className={`w-3.5 h-3.5 mr-1.5 ${taxEstimateLoading ? 'animate-spin' : ''}`} />
                          Calculate
                        </Button>
                      </div>

                      {taxEstimateLoading ? (
                        <div className="flex items-center justify-center py-8">
                          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                        </div>
                      ) : taxEstimateError ? (
                        <div className="p-3 bg-red-50 dark:bg-transparent border border-red-200 dark:border-red-800 rounded-lg flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 mt-0.5" />
                          <p className="text-xs text-red-800 dark:text-red-200">
                            <strong>Calculation Error:</strong> {taxError instanceof Error ? taxError.message : 'Unknown error'}
                          </p>
                        </div>
                      ) : taxEstimate ? (
                        <div className="space-y-3">
                          {/* Summary */}
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                            <div className="bg-muted p-3 rounded">
                              <p className="text-xs text-muted-foreground">Flat Fees</p>
                              <p className="font-semibold text-lg">${taxEstimate.taxBreakdown.flatFees.toFixed(2)}</p>
                            </div>
                            <div className="bg-muted p-3 rounded">
                              <p className="text-xs text-muted-foreground">% Based Taxes</p>
                              <p className="font-semibold text-lg">
                                ${(taxEstimate.taxBreakdown.accessTaxes + taxEstimate.taxBreakdown.voiceTaxes + taxEstimate.taxBreakdown.ildVoiceTaxes).toFixed(2)}
                              </p>
                            </div>
                            <div className="bg-green-100 dark:bg-transparent dark:border dark:border-green-800 p-3 rounded">
                              <p className="text-xs text-green-700 dark:text-green-300">Total Tax</p>
                              <p className="font-semibold text-lg text-green-800 dark:text-green-200">${taxEstimate.totalCommunicationTax.toFixed(2)}</p>
                            </div>
                            <div className="bg-blue-100 dark:bg-transparent dark:border dark:border-blue-800 p-3 rounded">
                              <p className="text-xs text-blue-700 dark:text-blue-300">Effective Rate</p>
                              <div className="flex items-baseline gap-2">
                                <p className="font-semibold text-lg text-blue-800 dark:text-blue-200">{taxEstimate.effectiveTaxRate.toFixed(2)}%</p>
                                {taxComparison && (
                                  <div 
                                    className={`text-[10px] px-1 h-4 leading-none border rounded flex items-center ${
                                      taxComparison.isHigh 
                                        ? "bg-red-50 text-red-700 border-red-200 dark:bg-transparent dark:text-red-300 dark:border-red-800" 
                                        : taxComparison.isLow 
                                          ? "bg-green-50 text-green-700 border-green-200 dark:bg-transparent dark:text-green-300 dark:border-green-800" 
                                          : "bg-muted text-foreground border-border"
                                    }`}
                                  >
                                    {taxComparison.isHigh ? "High" : taxComparison.isLow ? "Low" : "Avg"}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>

                          {taxComparison && taxComparison.isHigh && (
                            <div className="p-3 bg-amber-50 dark:bg-transparent border border-amber-200 dark:border-amber-800 rounded-lg flex items-start gap-2">
                              <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5" />
                              <p className="text-xs text-amber-800 dark:text-amber-200">
                                Similar plans in <strong>{taxComparison.minState}</strong> have lower taxes ({taxComparison.minRate.toFixed(2)}% vs {taxEstimate.effectiveTaxRate.toFixed(2)}%).
                              </p>
                            </div>
                          )}

                          {/* Detailed Breakdown */}
                          <details className="text-sm">
                            <summary className="cursor-pointer text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300">View detailed breakdown</summary>
                            <div className="mt-2 space-y-1 pl-4 border-l-2 border-border">
                              <div className="grid grid-cols-2 gap-2 text-xs">
                                <div><span className="text-muted-foreground">Access Taxes:</span> ${taxEstimate.taxBreakdown.accessTaxes.toFixed(2)}</div>
                                <div><span className="text-muted-foreground">Voice Taxes:</span> ${taxEstimate.taxBreakdown.voiceTaxes.toFixed(2)}</div>
                                <div><span className="text-muted-foreground">ILD Voice Taxes:</span> ${taxEstimate.taxBreakdown.ildVoiceTaxes.toFixed(2)}</div>
                                <div><span className="text-muted-foreground">Data Taxes:</span> ${taxEstimate.taxBreakdown.dataTaxes.toFixed(2)} (non-taxed)</div>
                                <div><span className="text-muted-foreground">SMS Taxes:</span> ${taxEstimate.taxBreakdown.smsTaxes.toFixed(2)} (non-taxed)</div>
                              </div>
                              {taxEstimate.taxDetails && taxEstimate.taxDetails.length > 0 && (
                                <div className="mt-2 pt-2 border-t">
                                  <p className="text-xs font-medium text-foreground mb-1">Individual Taxes Applied:</p>
                                  {taxEstimate.taxDetails.slice(0, 10).map((tax: { name: string; amount: number; type: string }, idx: number) => (
                                    <div key={idx} className="flex justify-between text-xs">
                                      <span className="text-muted-foreground">{tax.name}</span>
                                      <span className={tax.type === 'flat' ? 'text-orange-600' : 'text-blue-600'}>
                                        ${tax.amount.toFixed(2)} {tax.type === 'flat' ? '(flat)' : ''}
                                      </span>
                                    </div>
                                  ))}
                                  {taxEstimate.taxDetails.length > 10 && (
                                    <p className="text-xs text-muted-foreground mt-1">...and {taxEstimate.taxDetails.length - 10} more</p>
                                  )}
                                </div>
                              )}
                            </div>
                          </details>
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">Enter a price and select a state to see tax estimate</p>
                      )}
                    </div>
                  )}
                </CollapsibleContent>
              </Collapsible>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Distribution Channels */}
      <Card>
        <CardHeader>
          <CardTitle>Distribution Channels</CardTitle>
          <p className="text-sm text-muted-foreground">Select which channels can sell this plan.</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="mb-6 p-4 bg-muted rounded-lg space-y-4">
            <FormField
              control={form.control}
              name="enableShortcodes"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center justify-between">
                  <div className="space-y-0.5">
                    <FormLabel className="text-base font-medium">Shortcode Setup</FormLabel>
                    <p className="text-sm text-muted-foreground">Enable specialized shortcodes (611, 411, 311, 988)</p>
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

            {enableShortcodes && (
              <div className="space-y-6 pt-4 border-t border-border">
                {[
                  { id: "611", label: "611 (Customer Service)", name: "shortcode611", enabled: "shortcode611Enabled", endpoint: "shortcode611Endpoint" },
                  { id: "411", label: "411 (Directory Assistance)", name: "shortcode411", enabled: "shortcode411Enabled", endpoint: "shortcode411Endpoint" },
                  { id: "311", label: "311 (Non-Emergency Services)", name: "shortcode311", enabled: "shortcode311Enabled", endpoint: "shortcode311Endpoint" },
                  { id: "988", label: "988 (Suicide & Crisis Lifeline)", name: "shortcode988", enabled: "shortcode988Enabled", endpoint: "shortcode988Endpoint" },
                ].map((sc) => (
                  <div key={sc.id} className="p-4 bg-background border rounded-md space-y-4">
                    <FormField
                      control={form.control}
                      name={sc.enabled}
                      render={({ field }) => (
                        <FormItem className="flex flex-row items-center justify-between">
                          <FormLabel className="font-medium text-foreground">{sc.label}</FormLabel>
                          <FormControl>
                            <Switch
                              checked={field.value ?? false}
                              onCheckedChange={field.onChange}
                            />
                          </FormControl>
                        </FormItem>
                      )}
                    />

                    {form.watch(sc.enabled) && (
                      <div className="space-y-4 pt-2">
                        <FormField
                          control={form.control}
                          name={sc.endpoint}
                          render={({ field }) => (
                            <FormItem className="space-y-3">
                              <FormLabel className="text-sm font-medium">Termination Type</FormLabel>
                              <FormControl>
                                <RadioGroup
                                  onValueChange={field.onChange}
                                  value={field.value}
                                  className="flex flex-row space-x-4"
                                >
                                  <div className="flex items-center space-x-2">
                                    <RadioGroupItem value="msisdn" id={`${sc.id}-msisdn`} />
                                    <Label htmlFor={`${sc.id}-msisdn`} className="font-normal">10-digit MSISDN</Label>
                                  </div>
                                  <div className="flex items-center space-x-2">
                                    <RadioGroupItem value="url" id={`${sc.id}-url`} />
                                    <Label htmlFor={`${sc.id}-url`} className="font-normal">URL Endpoint</Label>
                                  </div>
                                </RadioGroup>
                              </FormControl>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name={sc.name}
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-sm">
                                {form.watch(sc.endpoint) === 'url' ? 'Termination URL' : 'Termination Number (MSISDN)'}
                              </FormLabel>
                              <FormControl>
                                <Input 
                                  {...field} 
                                  placeholder={form.watch(sc.endpoint) === 'url' ? "https://api.example.com/terminate" : "1111111111"}
                                  className="bg-background"
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <FormField
            control={form.control}
            name="channels"
            render={() => (
              <FormItem>
                <div className="space-y-3">
                  {CHANNELS.map((channel) => (
                    <FormField
                      key={channel.value}
                      control={form.control}
                      name="channels"
                      render={({ field }) => {
                        return (
                          <FormItem className="flex flex-row items-center space-x-3 space-y-0">
                            <FormControl>
                              <Checkbox
                                checked={field.value?.includes(channel.value)}
                                onCheckedChange={(checked) => {
                                  const updatedChannels = checked
                                    ? [...(field.value || []), channel.value]
                                    : (field.value || []).filter((value: string) => value !== channel.value);
                                  field.onChange(updatedChannels);
                                }}
                              />
                            </FormControl>
                            <div className="flex items-center space-x-2">
                              {getChannelIcon(channel.value)}
                              <FormLabel className="font-normal">
                                {channel.label}
                              </FormLabel>

                            </div>
                          </FormItem>
                        );
                      }}
                    />
                  ))}
                </div>
                <FormMessage />
              </FormItem>
            )}
          />

          {/* Billing Configuration */}
          <div className="grid grid-cols-2 gap-6 pt-4 border-t border-border">
            <FormField
              control={form.control}
              name="billOn"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Bill-on</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="PlanActivation">Plan activation</SelectItem>
                      <SelectItem value="Usage">Usage-based</SelectItem>
                      <SelectItem value="Scheduled">Scheduled billing</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="billTo"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Bill-to</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="Customer">Customer</SelectItem>
                      <SelectItem value="Partner">Partner</SelectItem>
                      <SelectItem value="Reseller">Reseller</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </CardContent>
      </Card>

      {/* KYC Configuration */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-primary" />
            KYC (Know Your Customer)
          </CardTitle>
          <p className="text-sm text-muted-foreground">Configure customer verification requirements for this plan.</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField
            control={form.control}
            name="kycRequired"
            render={({ field }) => (
              <FormItem className="flex flex-row items-center justify-between">
                <div className="space-y-0.5">
                  <FormLabel className="text-base font-medium">KYC Required</FormLabel>
                  <p className="text-sm text-muted-foreground">
                    {selectedCountry === 'Mexico' 
                      ? 'Required for Mexico - regulatory compliance' 
                      : 'Enable customer identity verification for this plan'}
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

          {/* Expanded KYC Options - shown when KYC is required */}
          {kycRequired && (
            <div className="pl-4 border-l-2 border-primary/20 space-y-4 mt-4">
              <p className="text-sm font-medium text-foreground mb-3">Verification Requirements</p>
              
              <FormField
                control={form.control}
                name="kycRealNameRequired"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value ?? false}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">
                        Real Name
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        Customer must provide their legal full name
                      </p>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="kycVerifiedIdRequired"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value ?? false}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">
                        Verified ID (CURP Number)
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        Customer must provide and verify their government-issued ID number
                      </p>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="kycVerifiedAddressRequired"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value ?? false}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">
                        Verified Address
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        Customer must provide and verify their residential address
                      </p>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="kycVerifyBiometrics"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value ?? false}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">Verify biometrics (includes live picture verification)</FormLabel>
                      <p className="text-xs text-muted-foreground">Facial recognition and liveness detection required</p>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="kycEsimAuthenticate"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value ?? false}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">eSIM authenticate</FormLabel>
                      <p className="text-xs text-muted-foreground">Device compatibility and ownership verification via eSIM</p>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="kycRegisterNfcCard"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value ?? false}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">Register NFC enabled card</FormLabel>
                      <p className="text-xs text-muted-foreground">Physical identity card verification via NFC reader</p>
                    </div>
                  </FormItem>
                )}
              />
            </div>
          )}
        </CardContent>
      </Card>

      </ReadOnlyFieldset>

      {/* Navigation Buttons */}
      <StepNavigationButtons 
        currentStep={5} 
        onNextBeforeNavigate={validateBeforeNext}
      />
    </div>
  );
}