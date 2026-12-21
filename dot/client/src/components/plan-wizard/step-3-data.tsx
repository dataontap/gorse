import { useFormContext, useFieldArray } from "react-hook-form";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { DATA_UNITS, SPEED_OPTIONS, TRAFFIC_LABELS, QCI_PRIORITIES } from "@/lib/constants";
import { planSpeedOption } from "@shared/plan-speed-tiers";
import { usePlanWizard } from "@/hooks/use-plan-wizard";
import StepNavigationButtons from "./step-navigation-buttons";
import { ReadOnlyFieldset, useWizardReadOnly } from "./wizard-readonly-context";
import { Plus, Trash2, Database, Wifi, Network, HelpCircle, Globe } from "lucide-react";
import WebhookConfiguration from "./webhook-configuration";
import { useQuery } from "@tanstack/react-query";
import { BrandPortalPolicySummary } from "@/components/captive-portal-settings";

interface TrafficLabelAPI {
  id: number;
  name: string;
  isActive: boolean;
}

interface SpeedTemplateAPI {
  id: number;
  name: string;
  speedValue: string;
  speedLabel: string;
  isActive: boolean;
}

export default function Step3Data() {
  const {subscriberMode}=useWizardReadOnly();
  const form = useFormContext();
  const { nextStep, prevStep } = usePlanWizard();

  const { data: apiTrafficLabels } = useQuery<TrafficLabelAPI[]>({
    queryKey: ["/api/data-config/traffic-labels/active"],
  });

  const { data: apiSpeedTemplates } = useQuery<SpeedTemplateAPI[]>({
    queryKey: ["/api/data-config/speed-templates/active"],
  });

  // Task #184 — load network slice catalog for the dropdown.
  const networkSlicesQuery = useQuery<any[]>({
    queryKey: ["/api/admin/network-slices"],
    enabled: !subscriberMode,
  });

  const trafficLabelOptions = apiTrafficLabels && apiTrafficLabels.length > 0
    ? apiTrafficLabels.map((l) => l.name)
    : TRAFFIC_LABELS;

  const speedOptions = apiSpeedTemplates && apiSpeedTemplates.length > 0
    ? apiSpeedTemplates.map(planSpeedOption)
    : SPEED_OPTIONS;

  const { fields: dataBlockFields, append: appendDataBlock, remove: removeDataBlock } = useFieldArray({
    control: form.control,
    name: "dataBlocks"
  });

  const handleNext = () => {
    nextStep();
  };

  const addDataEntitlement = () => {
    appendDataBlock({
      label: "",
      amount: "",
      unit: "",
      speed: "",
      qciPriority: 9,
      enableHotspot: false,
      hotspotPolicy: "",
      hotspotRoamingLimit: 0,
      limitHotspotDevices: false,
      maxHotspotDevices: 0
    });
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-8">
      <div className="mb-8">
        <h2 className="text-2xl font-semibold text-foreground mb-2">Step 3 of 6: Data Configuration</h2>
        <p className="text-muted-foreground">Configure network priority and add data entitlements with labels, amounts, units, and speeds.</p>
      </div>
      <ReadOnlyFieldset className="space-y-8">



      {/* Data Entitlements */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <Database className="w-5 h-5 text-primary" />
              Data Entitlements
            </CardTitle>
            <Button
              type="button"
              onClick={addDataEntitlement}
              className="px-4 py-2"
            >
              <Plus className="w-4 h-4" />
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">Configure multiple data allowances with specific labels and speeds.</p>
        </CardHeader>
        <CardContent className="space-y-6">
          {dataBlockFields.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Database className="w-12 h-12 mx-auto mb-4 text-muted-foreground" />
              <p>No data entitlements configured yet.</p>
              <p className="text-sm">Click "Add Data" to get started.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {dataBlockFields.map((field, index) => (
                <div key={field.id} className="border rounded-lg p-6bg-muted">
                  <div className="flex items-center justify-between mb-4">
                    <h4 className="font-medium text-foreground">Data Entitlement {index + 1}</h4>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeDataBlock(index)}
                      className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:text-red-300 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                    <FormField
                      control={form.control}
                      name={`dataBlocks.${index}.label`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs sm:text-sm">Label</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger className="h-9 text-sm">
                                <SelectValue placeholder="Label" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {trafficLabelOptions.map((label) => (
                                <SelectItem key={label} value={label}>
                                  {label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name={`dataBlocks.${index}.amount`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs sm:text-sm">Amount</FormLabel>
                          <FormControl>
                            <Input
                              type="number"
                              placeholder="30"
                              className="h-9 text-sm"
                              {...field}
                              onChange={(e) => field.onChange(e.target.value)}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name={`dataBlocks.${index}.unit`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs sm:text-sm">Unit</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger className="h-9 text-sm">
                                <SelectValue placeholder="Unit" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {DATA_UNITS.map((unit) => (
                                <SelectItem key={unit.value} value={unit.value}>
                                  {unit.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name={`dataBlocks.${index}.speed`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs sm:text-sm">Speed</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger className="h-9 text-sm">
                                <SelectValue placeholder="Speed" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {field.value && !speedOptions.some(speed => speed.value === field.value) && (
                                <SelectItem value={field.value} disabled>{field.value} (existing plan speed)</SelectItem>
                              )}
                              {speedOptions.map((speed) => (
                                <SelectItem key={speed.value} value={speed.value}>
                                  {speed.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name={`dataBlocks.${index}.qciPriority`}
                      render={({ field }) => (
                        <FormItem className="col-span-2 sm:col-span-1">
                          <FormLabel className="text-xs sm:text-sm flex items-center gap-1.5">
                            QCI Priority
                            <HelpCircle 
                              className="h-3 w-3 text-blue-400 cursor-pointer hover:text-blue-600 transition-colors" 
                              onClick={() => {
                                const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                                if (pill) pill.click();
                                setTimeout(() => {
                                  const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                                  if (textarea) {
                                    textarea.value = "What is QCI Priority and how does it affect network performance?";
                                    const event = new Event('input', { bubbles: true });
                                    textarea.dispatchEvent(event);
                                  }
                                }, 500);
                               }}
                            />
                          </FormLabel>
                          <Select onValueChange={(value) => field.onChange(parseInt(value))} value={field.value?.toString() || "9"}>
                            <FormControl>
                              <SelectTrigger className="h-9 text-sm">
                                <SelectValue placeholder="QCI" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {QCI_PRIORITIES.map((qci) => (
                                <SelectItem key={qci.value} value={qci.value.toString()}>
                                  {qci.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  {/* Enable Hotspot Toggle */}
                  <div className="mt-4 pt-4 border-t border-border">
                    <FormField
                      control={form.control}
                      name={`dataBlocks.${index}.enableHotspot`}
                      render={({ field }) => (
                        <FormItem className="flex flex-row items-center justify-between">
                          <div className="space-y-0.5">
                            <FormLabel className="flex items-center gap-2">
                              <Wifi className="w-4 h-4 text-blue-500" />
                              Enable Hotspot
                            </FormLabel>
                            <p className="text-sm text-muted-foreground">
                              Allow hotspot functionality for this data entitlement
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

                    {/* Hotspot Policies - Show when enabled */}
                    {form.watch(`dataBlocks.${index}.enableHotspot`) && (
                      <div className="mt-4 p-4 bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg space-y-4">
                        <FormField
                          control={form.control}
                          name={`dataBlocks.${index}.hotspotPolicy`}
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-sm font-medium text-blue-800 dark:text-blue-200">
                                Hotspot Policy
                              </FormLabel>
                              <FormControl>
                                <RadioGroup
                                  onValueChange={field.onChange}
                                  value={field.value}
                                  className="mt-2 space-y-3"
                                >
                                  <div className="flex items-center space-x-2">
                                    <RadioGroupItem value="same-as-plan" id={`same-as-plan-${index}`} />
                                    <Label htmlFor={`same-as-plan-${index}`} className="text-sm">Same policy as plan</Label>
                                  </div>
                                  <div className="space-y-2">
                                    <div className="flex items-center space-x-2">
                                      <RadioGroupItem value="separate-roaming" id={`separate-roaming-${index}`} />
                                      <Label htmlFor={`separate-roaming-${index}`} className="text-sm">Separate roaming policy (per configured timeframe)</Label>
                                    </div>
                                    {field.value === "separate-roaming" && (
                                      <div className="ml-6">
                                        <FormField
                                          control={form.control}
                                          name={`dataBlocks.${index}.hotspotRoamingLimit`}
                                          render={({ field: limitField }) => (
                                            <FormItem>
                                              <FormControl>
                                                <div className="flex items-center gap-2">
                                                  <Input
                                                    type="number"
                                                    placeholder="0"
                                                    className="w-24"
                                                    {...limitField}
                                                    onChange={(e) => limitField.onChange(parseFloat(e.target.value) || 0)}
                                                  />
                                                  <span className="text-sm text-muted-foreground">GBs</span>
                                                </div>
                                              </FormControl>
                                            </FormItem>
                                          )}
                                        />
                                      </div>
                                    )}
                                  </div>
                                </RadioGroup>
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name={`dataBlocks.${index}.limitHotspotDevices`}
                          render={({ field }) => (
                            <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                              <FormControl>
                                <input
                                  type="checkbox"
                                  checked={field.value || false}
                                  onChange={(e) => field.onChange(e.target.checked)}
                                  className="w-4 h-4 text-blue-600 bg-muted border-border rounded focus:ring-blue-500 focus:ring-2 mt-0.5"
                                />
                              </FormControl>
                              <div className="flex-1 space-y-2">
                                <Label className="text-sm font-medium">Limit number of devices</Label>
                                {field.value && (
                                  <FormField
                                    control={form.control}
                                    name={`dataBlocks.${index}.maxHotspotDevices`}
                                    render={({ field: devicesField }) => (
                                      <FormItem>
                                        <FormControl>
                                          <div className="flex items-center gap-2">
                                            <Input
                                              type="number"
                                              placeholder="0"
                                              className="w-24"
                                              {...devicesField}
                                              onChange={(e) => devicesField.onChange(parseInt(e.target.value) || 0)}
                                            />
                                            <span className="text-sm text-muted-foreground">devices allowed</span>
                                          </div>
                                        </FormControl>
                                      </FormItem>
                                    )}
                                  />
                                )}
                              </div>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name={`dataBlocks.${index}.limitVideoResolution`}
                          render={({ field }) => (
                            <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                              <FormControl>
                                <input
                                  type="checkbox"
                                  checked={field.value || false}
                                  onChange={(e) => field.onChange(e.target.checked)}
                                  className="w-4 h-4 text-blue-600 bg-muted border-border rounded focus:ring-blue-500 focus:ring-2 mt-0.5"
                                />
                              </FormControl>
                              <div className="flex-1 space-y-2">
                                <Label className="text-sm font-medium">Limit video resolution on Hotspot to 480p</Label>
                              </div>
                            </FormItem>
                          )}
                        />
                      </div>
                    )}
                  </div>

                  {/* Country Applicability */}
                  <div className="mt-4 pt-4 border-t border-border">
                    <div className="space-y-3">
                      <FormField
                        control={form.control}
                        name={`dataBlocks.${index}.appliesToHome`}
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center space-x-3 space-y-0">
                            <FormControl>
                              <input
                                type="checkbox"
                                checked={field.value || false}
                                onChange={field.onChange}
                                className="w-4 h-4 text-blue-600 bg-muted border-border rounded focus:ring-blue-500 focus:ring-2"
                              />
                            </FormControl>
                            <FormLabel className="text-sm font-normal">
                              Applies to Home Countries
                            </FormLabel>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name={`dataBlocks.${index}.appliesToRoam`}
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center space-x-3 space-y-0">
                            <FormControl>
                              <input
                                type="checkbox"
                                checked={field.value || false}
                                onChange={field.onChange}
                                className="w-4 h-4 text-blue-600 bg-muted border-border rounded focus:ring-blue-500 focus:ring-2"
                              />
                            </FormControl>
                            <FormLabel className="text-sm font-normal">
                              Applies to Roam Countries
                            </FormLabel>
                          </FormItem>
                        )}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Network Slice Selection (Task #184) — replaces free-text networkSlice
          field with a dropdown of catalog slices. Backward compatible: legacy
          plans still display the text in `networkSlice` column. */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Network className="w-5 h-5 text-cyan-600" />
            Network Slice
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Pick a 3GPP network slice from the catalog. Subscribers on this plan will be
            constrained to the slice's group bindings (if any). Leave unset to use the brand
            default.
          </p>
        </CardHeader>
        <CardContent>
          <FormField
            control={form.control}
            name="networkSliceId"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-sm">Slice (catalog)</FormLabel>
                <Select
                  onValueChange={(v) => field.onChange(v === "_none" ? null : v)}
                  value={field.value || "_none"}
                >
                  <FormControl>
                    <SelectTrigger className="h-9 text-sm">
                      <SelectValue placeholder="No slice (default)" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="_none">No slice (default)</SelectItem>
                    {(networkSlicesQuery.data ?? []).map((s: any) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name} — SST {s.sst}
                        {s.sd ? ` / 0x${s.sd}` : ""} ({s.category})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Manage slices at <a href="/admin/network-slices" className="underline" target="_blank" rel="noreferrer">/admin/network-slices</a>.
                </p>
                <FormMessage />
              </FormItem>
            )}
          />
        </CardContent>
      </Card>

      {/* Webhook Configuration */}
      <WebhookConfiguration />

      <Card className="border-dashed bg-muted/30">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Globe className="h-4 w-4 text-primary" />
            Brand captive portal policy
          </CardTitle>
        </CardHeader>
        <CardContent>
          <BrandPortalPolicySummary brandId={form.watch("brandId")} />
        </CardContent>
      </Card>

      </ReadOnlyFieldset>

      {/* Navigation Buttons */}
      <StepNavigationButtons currentStep={3} />
    </div>
  );
}