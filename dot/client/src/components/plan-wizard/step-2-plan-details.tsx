import { useFormContext } from "react-hook-form";
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Info } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { DURATION_OPTIONS, GRACE_PERIOD_OPTIONS } from "@/lib/constants";
import { usePlanWizard } from "@/hooks/use-plan-wizard";
import StepNavigationButtons from "./step-navigation-buttons";
import { ReadOnlyFieldset } from "./wizard-readonly-context";

import { PaygValidityPanel } from './payg-validity';

export default function Step2PlanDetails({fixedPayg = false}: {fixedPayg?:boolean}) {
  const form = useFormContext();
  const { nextStep, prevStep } = usePlanWizard();

  // Validation function for navigation buttons
  const validateBeforeNext = async () => {
    return await form.trigger(['planClass', 'supportedRecurrence', 'duration']);
  };

  const duration = form.watch('duration');

  return (
    <div className="w-full max-w-4xl mx-auto space-y-8">
      <div className="mb-8">
        <h2 className="text-2xl font-semibold text-foreground mb-2">Step 2 of 6: Type & Lifecycle</h2>
        <p className="text-muted-foreground">Configure plan classification and lifecycle settings.</p>
      </div>
      {fixedPayg && <PaygValidityPanel details />}
      <ReadOnlyFieldset className="space-y-8">

      <div className="bg-background rounded-xl border border-border p-6 space-y-6">
        <div>
          <FormLabel className="text-base font-medium mb-4 block">Class</FormLabel>
          <FormField
            control={form.control}
            name="planClass"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <RadioGroup
                    onValueChange={field.onChange}
                    value={field.value}
                    className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
                  >
                    <div className="flex items-start space-x-2 p-4 border rounded-lg">
                      <RadioGroupItem value="Base" id="base" className="mt-0.5" />
                      <div className="flex-1">
                        <Label htmlFor="base" className="font-medium">Base</Label>
                        <p className="text-sm text-muted-foreground mt-1">
                          Fixed duration Plan that provides access to telecom services.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start space-x-2 p-4 border rounded-lg">
                      <RadioGroupItem value="Booster" id="booster" className="mt-0.5" />
                      <div className="flex-1">
                        <Label htmlFor="booster" className="font-medium">Booster</Label>
                        <p className="text-sm text-muted-foreground mt-1">
                          Add-on used to provide additional telecom services during the duration of an active Base Plan.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start space-x-2 p-4 border rounded-lg">
                      <RadioGroupItem value="Add-on" id="addon" className="mt-0.5" />
                      <div className="flex-1">
                        <Label htmlFor="addon" className="font-medium">Add-on</Label>
                        <p className="text-sm text-muted-foreground mt-1">
                          Recurring add-on used to provide additional telecom services during the duration of an active Base Plan.
                        </p>
                      </div>
                    </div>
                  </RadioGroup>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <div>
          <FormLabel className="text-base font-medium mb-4 block">Supported recurrence</FormLabel>
          <div className="space-y-4">
            <FormField
              control={form.control}
              name="supportedRecurrence"
              render={({ field }) => (
                <FormItem>
                  <FormControl>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="flex items-start space-x-2 p-3 sm:p-4 border rounded-lg">
                        <input
                          type="checkbox"
                          id="onetime"
                          checked={field.value?.includes('OneTime') || false}
                          onChange={(e) => {
                            const currentValue = field.value || [];
                            if (e.target.checked) {
                              field.onChange([...currentValue, 'OneTime']);
                            } else {
                              field.onChange(currentValue.filter((val: string) => val !== 'OneTime'));
                            }
                          }}
                          className="w-4 h-4 text-blue-600 bg-muted border-border rounded focus:ring-blue-500 focus:ring-2 mt-0.5"
                        />
                        <div className="flex-1">
                          <Label htmlFor="onetime" className="font-medium cursor-pointer">One time</Label>
                          <p className="text-xs sm:text-sm text-muted-foreground mt-1">
                            Applies once to a Line and doesn't renew after consumption or expiration.
                          </p>
                        </div>
                      </div>
                      <div className="flex items-start space-x-2 p-3 sm:p-4 border rounded-lg">
                        <input
                          type="checkbox"
                          id="recurring"
                          checked={field.value?.includes('Recurring') || false}
                          onChange={(e) => {
                            const currentValue = field.value || [];
                            if (e.target.checked) {
                              field.onChange([...currentValue, 'Recurring']);
                            } else {
                              field.onChange(currentValue.filter((val: string) => val !== 'Recurring'));
                            }
                          }}
                          className="w-4 h-4 text-blue-600 bg-muted border-border rounded focus:ring-blue-500 focus:ring-2 mt-0.5"
                        />
                        <div className="flex-1">
                          <Label htmlFor="recurring" className="font-medium cursor-pointer">Recurring</Label>
                          <p className="text-xs sm:text-sm text-muted-foreground mt-1">
                            Used to create recurring Subscriptions that renew based on their configuration.
                          </p>
                        </div>
                      </div>
                    </div>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {form.watch('supportedRecurrence')?.includes('Recurring') && (
              <div className="mt-4 p-4 bg-blue-50/50 dark:bg-transparent rounded-lg border border-blue-100 dark:border-blue-800 space-y-4">
                <h4 className="text-sm font-semibold text-blue-900 dark:text-blue-200 flex items-center gap-2">
                  <Info className="w-4 h-4" />
                  Fixed Term Configuration
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="fixedTermCycles"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs font-medium text-foreground">Cycles (Months)</FormLabel>
                        <FormControl>
                          <Input
                            type="number"
                            min="0"
                            max="36"
                            placeholder="Up to 36"
                            {...field}
                            disabled={!!form.watch('fixedTermDuration') && form.watch('fixedTermDuration') !== 'none'}
                            value={field.value || ''}
                            onChange={(e) => {
                              const val = e.target.value ? Math.min(36, parseInt(e.target.value)) : 0;
                              field.onChange(val);
                              if (val > 0) {
                                form.setValue('fixedTermDuration', 'none');
                              }
                            }}
                          />
                        </FormControl>
                        <FormDescription className="text-[10px]">
                          Maximum 36 months
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="fixedTermDuration"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs font-medium text-foreground">Duration</FormLabel>
                        <Select 
                          onValueChange={(val) => {
                            field.onChange(val);
                            if (val !== 'none') {
                              form.setValue('fixedTermCycles', 0);
                            }
                          }} 
                          value={field.value || "none"}
                          disabled={!!form.watch('fixedTermCycles') && form.watch('fixedTermCycles') > 0}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Select duration" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="none">None</SelectItem>
                            <SelectItem value="6_months">6 Months</SelectItem>
                            <SelectItem value="1_year">1 Year</SelectItem>
                            <SelectItem value="2_years">2 Years</SelectItem>
                            <SelectItem value="3_years">3 Years</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormDescription className="text-[10px]">
                          Predefined contract terms
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </div>
            )}

            <FormField
              control={form.control}
              name="oneTimeUseOnly"
              render={({ field }) => (
                <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-4">
                  <FormControl>
                    <input
                      type="checkbox"
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      className="w-4 h-4 text-blue-600 bg-muted border-border rounded focus:ring-blue-500 focus:ring-2 mt-0.5"
                    />
                  </FormControl>
                  <div className="space-y-1 leading-none">
                    <Label className="text-sm font-medium cursor-pointer">
                      Do not allow to subscribe again (plan becomes one time use only per this lineID)
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      When enabled, each line can only subscribe to this plan once
                    </p>
                  </div>
                </FormItem>
              )}
            />
          </div>
        </div>

        <Separator />

        <div className="space-y-4">
          <FormField
            control={form.control}
            name="sendWelcomeSmsOnFirstAttach"
            render={({ field }) => (
              <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-4">
                <FormControl>
                  <Checkbox
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
                <div className="space-y-1 leading-none">
                  <FormLabel className="text-sm font-medium cursor-pointer">
                    Send Welcome SMS on first attach
                  </FormLabel>
                </div>
              </FormItem>
            )}
          />

          {form.watch("sendWelcomeSmsOnFirstAttach") && (
            <FormField
              control={form.control}
              name="welcomeSmsOnFirstAttachMessage"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-xs font-medium text-foreground">Welcome SMS Message</FormLabel>
                  <FormControl>
                    <div className="space-y-1">
                      <Textarea
                        placeholder="Enter welcome message..."
                        className="resize-none"
                        maxLength={160}
                        {...field}
                        value={field.value || ""}
                      />
                      <div className="text-[10px] text-muted-foreground text-right">
                        {(field.value?.length || 0)}/160 characters
                      </div>
                    </div>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}
        </div>

        {!fixedPayg && <>
        <div>
          <FormLabel className="text-base font-medium mb-4 block">Duration</FormLabel>
          <FormField
            control={form.control}
            name="duration"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <RadioGroup
                    onValueChange={field.onChange}
                    value={field.value}
                    className="grid grid-cols-1 sm:grid-cols-2 gap-3"
                  >
                    {DURATION_OPTIONS.map((option) => (
                      <div key={option.value} className="flex items-center space-x-2 p-2 border rounded">
                        <RadioGroupItem value={option.value} id={option.value} />
                        <Label htmlFor={option.value} className="text-sm">{option.label}</Label>
                      </div>
                    ))}
                  </RadioGroup>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        {duration === "Custom" && (
          <FormField
            control={form.control}
            name="customDuration"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Custom Duration (Seconds)</FormLabel>
                <FormControl>
                  <Input 
                    type="number" 
                    placeholder="Enter number of seconds" 
                    {...field}
                    onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        )}

        </>}
        <Separator />

        <div>
          <FormLabel className="text-base font-medium mb-4 block">Lifecycle Configuration</FormLabel>
          <div className="grid grid-cols-2 gap-4">
            <FormField
                control={form.control}
                name="gracePeriodType"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Grace Period</FormLabel>
                    <Select onValueChange={(value) => {
                      field.onChange(value);
                      if (value === "NoGracePeriod") {
                        form.setValue("customGracePeriod", 0);
                      }
                    }} value={field.value || "NoGracePeriod"} defaultValue="NoGracePeriod">
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="No Grace Period" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {GRACE_PERIOD_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
          </div>

          {form.watch('gracePeriodType') === "Custom" && (
            <FormField
              control={form.control}
              name="customGracePeriod"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Custom Grace Period (Seconds)</FormLabel>
                  <FormControl>
                    <Input 
                      type="number" 
                      placeholder="Enter number of seconds" 
                      {...field}
                      onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}
        </div>

        <Separator />

        <div>
          <FormLabel className="text-base font-medium mb-4 block">Webhook Configuration</FormLabel>
          <FormField
            control={form.control}
            name="webhookUrl"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Webhook URL</FormLabel>
                <FormControl>
                  <Input 
                    placeholder="https://api.example.com/webhooks" 
                    {...field} 
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
      </div>

      </ReadOnlyFieldset>

      {/* Action Buttons */}
      {/* Navigation Buttons */}
      <StepNavigationButtons 
        currentStep={2} 
        onNextBeforeNavigate={validateBeforeNext}
      />
    </div>
  );
}