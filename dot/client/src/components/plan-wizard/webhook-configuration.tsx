import { useFormContext, useFieldArray } from "react-hook-form";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Plus, Trash2, Webhook, AlertCircle, Check, Globe } from "lucide-react";
import { useState } from "react";

// Event types and their descriptions
const WEBHOOK_EVENTS = [
  {
    value: "data_usage",
    label: "Data Usage",
    description: "Triggered when data usage reaches specific thresholds",
    hasSubtypes: true,
    subtypes: [
      { value: "general", label: "General Data", description: "Main data allowance usage" },
      { value: "hotspot", label: "Hotspot Data", description: "Hotspot data usage" },
    ]
  },
  {
    value: "voice_usage",
    label: "Voice Usage",
    description: "Triggered when voice usage reaches thresholds",
    hasSubtypes: false
  },
  {
    value: "sms_usage",
    label: "SMS Usage",
    description: "Triggered when SMS usage reaches thresholds",
    hasSubtypes: false
  },
  {
    value: "plan_activation",
    label: "Plan Activation",
    description: "Triggered when a plan is activated for a user",
    hasSubtypes: false
  },
  {
    value: "plan_expiry",
    label: "Plan Expiry",
    description: "Triggered when a plan expires",
    hasSubtypes: false
  },
  {
    value: "grace_period",
    label: "Grace Period",
    description: "Triggered when plan enters grace period",
    hasSubtypes: false
  },
  {
    value: "data_threshold",
    label: "Data Threshold",
    description: "Triggered at specific data usage percentages (50%, 80%, 100%)",
    hasSubtypes: true,
    subtypes: [
      { value: "50_percent", label: "50% Usage", description: "Alert at 50% data usage" },
      { value: "80_percent", label: "80% Usage", description: "Alert at 80% data usage" },
      { value: "100_percent", label: "100% Usage", description: "Alert at 100% data usage" },
    ]
  },
  {
    value: "voice_threshold",
    label: "Voice Threshold",
    description: "Triggered at specific voice usage percentages",
    hasSubtypes: false
  },
  {
    value: "sms_threshold",
    label: "SMS Threshold",
    description: "Triggered at specific SMS usage percentages",
    hasSubtypes: false
  }
];

// URL validation function
const isValidUrl = (string: string) => {
  try {
    new URL(string);
    return true;
  } catch (_) {
    return false;
  }
};

interface WebhookConfigurationProps {
  planId?: string;
}

export default function WebhookConfiguration({ planId }: WebhookConfigurationProps) {
  const form = useFormContext();
  const [validationErrors, setValidationErrors] = useState<Record<number, string>>({});

  const { fields: webhookFields, append: appendWebhook, remove: removeWebhook } = useFieldArray({
    control: form.control,
    name: "webhooks"
  });

  const addWebhook = () => {
    appendWebhook({
      eventType: "",
      eventSubtype: "",
      url: "",
      description: "",
      isActive: true,
      planId: planId || ""
    });
  };

  const validateWebhookUrl = (index: number, url: string) => {
    if (!url) {
      setValidationErrors(prev => ({ ...prev, [index]: "URL is required" }));
      return false;
    }

    if (!isValidUrl(url)) {
      setValidationErrors(prev => ({ ...prev, [index]: "Please enter a valid URL" }));
      return false;
    }

    if (!url.startsWith('https://')) {
      setValidationErrors(prev => ({ ...prev, [index]: "URL must use HTTPS for security" }));
      return false;
    }

    // Clear any existing error for this index
    setValidationErrors(prev => {
      const { [index]: removed, ...rest } = prev;
      return rest;
    });
    return true;
  };

  const getSelectedEvent = (eventType: string) => {
    return WEBHOOK_EVENTS.find(event => event.value === eventType);
  };

  const getEventBadgeColor = (eventType: string) => {
    const eventColorMap: Record<string, string> = {
      data_usage: "bg-blue-100 text-blue-800 dark:bg-transparent dark:text-blue-300 dark:border-blue-700",
      voice_usage: "bg-green-100 text-green-800 dark:bg-transparent dark:text-green-300 dark:border-green-700",
      sms_usage: "bg-purple-100 text-purple-800 dark:bg-transparent dark:text-purple-300 dark:border-purple-700",
      plan_activation: "bg-orange-100 text-orange-800 dark:bg-transparent dark:text-orange-300 dark:border-orange-700",
      plan_expiry: "bg-red-100 text-red-800 dark:bg-transparent dark:text-red-300 dark:border-red-700",
      grace_period: "bg-yellow-100 text-yellow-800 dark:bg-transparent dark:text-yellow-300 dark:border-yellow-700",
      data_threshold: "bg-indigo-100 text-indigo-800 dark:bg-transparent dark:text-indigo-300 dark:border-indigo-700",
      voice_threshold: "bg-emerald-100 text-emerald-800 dark:bg-transparent dark:text-emerald-300 dark:border-emerald-700",
      sms_threshold: "bg-pink-100 text-pink-800 dark:bg-transparent dark:text-pink-300 dark:border-pink-700"
    };
    return eventColorMap[eventType] || "bg-muted text-foreground";
  };

  return (
    <Card className="mb-6" data-testid="webhook-configuration-card">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="flex items-center gap-2">
            <Webhook className="w-5 h-5 text-primary" />
            Webhook Configuration
          </CardTitle>
          <Button
            type="button"
            onClick={addWebhook}
            className="px-4 py-2"
            data-testid="button-add-webhook"
          >
            <Plus className="w-4 h-4" />
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Configure webhook endpoints to receive real-time notifications for plan events and usage thresholds.
        </p>
      </CardHeader>

      <CardContent className="space-y-6">
        {webhookFields.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground" data-testid="webhook-empty-state">
            <Webhook className="w-12 h-12 mx-auto mb-4 text-muted-foreground" />
            <p>No webhook configurations yet.</p>
            <p className="text-sm">Click "Add Webhook" to set up event notifications.</p>
          </div>
        ) : (
          <div className="space-y-6">
            {webhookFields.map((field, index) => {
              const selectedEvent = getSelectedEvent(form.watch(`webhooks.${index}.eventType`));
              const eventType = form.watch(`webhooks.${index}.eventType`);
              const webhookUrl = form.watch(`webhooks.${index}.url`);
              const isUrlValid = webhookUrl && isValidUrl(webhookUrl) && webhookUrl.startsWith('https://');

              return (
                <div key={field.id} className="border rounded-lg p-6bg-muted" data-testid={`webhook-config-${index}`}>
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-3">
                      <h4 className="font-medium text-foreground">Webhook {index + 1}</h4>
                      {eventType && (
                        <Badge className={getEventBadgeColor(eventType)} data-testid={`badge-event-type-${index}`}>
                          {selectedEvent?.label}
                        </Badge>
                      )}
                      {isUrlValid && (
                        <div className="flex items-center gap-1 text-green-600" data-testid={`status-valid-${index}`}>
                          <Check className="w-4 h-4" />
                          <span className="text-sm">Valid</span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {/* Active/Inactive Toggle */}
                      <FormField
                        control={form.control}
                        name={`webhooks.${index}.isActive`}
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center space-x-2 space-y-0">
                            <FormControl>
                              <Switch
                                checked={field.value}
                                onCheckedChange={field.onChange}
                                data-testid={`switch-active-${index}`}
                              />
                            </FormControl>
                            <FormLabel className="text-sm font-normal">
                              {field.value ? "Active" : "Inactive"}
                            </FormLabel>
                          </FormItem>
                        )}
                      />

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => removeWebhook(index)}
                        className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:text-red-300 dark:hover:bg-red-950/40"
                        data-testid={`button-remove-webhook-${index}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4 mb-4">
                    {/* Event Type Selection */}
                    <FormField
                      control={form.control}
                      name={`webhooks.${index}.eventType`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Event Type *</FormLabel>
                          <Select
                            onValueChange={(value) => {
                              field.onChange(value);
                              // Clear subtype when event type changes
                              form.setValue(`webhooks.${index}.eventSubtype`, "");
                            }}
                            value={field.value}
                          >
                            <FormControl>
                              <SelectTrigger data-testid={`select-event-type-${index}`}>
                                <SelectValue placeholder="Select event type" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {WEBHOOK_EVENTS.map((event) => (
                                <SelectItem key={event.value} value={event.value}>
                                  <div>
                                    <div className="font-medium">{event.label}</div>
                                    <div className="text-sm text-muted-foreground">{event.description}</div>
                                  </div>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    {/* Event Subtype Selection - Show only if event has subtypes */}
                    {selectedEvent?.hasSubtypes && (
                      <FormField
                        control={form.control}
                        name={`webhooks.${index}.eventSubtype`}
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>Event Subtype</FormLabel>
                            <Select onValueChange={field.onChange} value={field.value}>
                              <FormControl>
                                <SelectTrigger data-testid={`select-event-subtype-${index}`}>
                                  <SelectValue placeholder="Select subtype" />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                {selectedEvent.subtypes?.map((subtype) => (
                                  <SelectItem key={subtype.value} value={subtype.value}>
                                    <div>
                                      <div className="font-medium">{subtype.label}</div>
                                      <div className="text-sm text-muted-foreground">{subtype.description}</div>
                                    </div>
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                  </div>

                  {/* Daily Data Limit Field */}
                  <FormField
                    control={form.control}
                    name="dailyDataLimit"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Daily Data Limit</FormLabel>
                        <FormControl>
                          <div className="flex items-center gap-2">
                            <Input
                              type="text"
                              placeholder="30"
                              {...field}
                              value={field.value || ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === "" || /^\d*\.?\d*$/.test(val)) {
                                  field.onChange(val);
                                }
                              }}
                              className="w-32"
                              data-testid={`input-daily-data-limit-${index}`}
                            />
                            <span className="text-sm text-muted-foreground">GB</span>
                          </div>
                        </FormControl>
                        <p className="text-sm text-muted-foreground">
                          Maximum data usage allowed per day (1 - 1000 GB)
                        </p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Webhook URL */}
                  <div className="mb-4">
                    <FormField
                      control={form.control}
                      name={`webhooks.${index}.url`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Webhook URL *</FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Globe className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                              <Input
                                placeholder="https://your-domain.com/webhook/endpoint"
                                className="pl-10"
                                {...field}
                                value={field.value || ""}
                                onChange={(e) => {
                                  field.onChange(e.target.value);
                                  validateWebhookUrl(index, e.target.value);
                                }}
                                onBlur={() => validateWebhookUrl(index, field.value)}
                                data-testid={`input-webhook-url-${index}`}
                              />
                              {validationErrors[index] && (
                                <AlertCircle className="absolute right-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-red-500" />
                              )}
                            </div>
                          </FormControl>
                          {validationErrors[index] && (
                            <p className="text-sm text-red-600 mt-1" data-testid={`error-webhook-url-${index}`}>
                              {validationErrors[index]}
                            </p>
                          )}
                          {!validationErrors[index] && (
                            <p className="text-sm text-muted-foreground mt-1">
                              HTTPS endpoint that will receive POST requests with event data
                            </p>
                          )}
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  {/* Description */}
                  <FormField
                    control={form.control}
                    name={`webhooks.${index}.description`}
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Description</FormLabel>
                        <FormControl>
                          <Textarea
                            placeholder="Optional: Describe the purpose of this webhook configuration"
                            className="resize-none"
                            rows={2}
                            {...field}
                            value={field.value || ""}
                            data-testid={`textarea-description-${index}`}
                          />
                        </FormControl>
                        <p className="text-sm text-muted-foreground">
                          Add a description to help identify this webhook configuration
                        </p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Event Information Display */}
                  {selectedEvent && (
                    <div className="mt-4 p-3 bg-blue-50 dark:bg-transparent rounded-lg border border-blue-200 dark:border-blue-800" data-testid={`event-info-${index}`}>
                      <h5 className="text-sm font-medium text-blue-800 dark:text-blue-200 mb-1">Event Information</h5>
                      <p className="text-sm text-blue-700 dark:text-blue-300">{selectedEvent.description}</p>
                      {selectedEvent.hasSubtypes && (
                        <p className="text-xs text-blue-600 dark:text-blue-400 mt-1">
                          This event supports subtypes for more specific notifications
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Webhook Guidelines */}
        {webhookFields.length > 0 && (
          <div className="mt-6 p-4 bg-yellow-50 dark:bg-transparent rounded-lg border border-yellow-200 dark:border-yellow-800" data-testid="webhook-guidelines">
            <h5 className="text-sm font-medium text-yellow-800 dark:text-yellow-200 mb-2">Webhook Guidelines</h5>
            <ul className="text-sm text-yellow-700 dark:text-yellow-300 space-y-1">
              <li>• All webhook URLs must use HTTPS for security</li>
              <li>• Your endpoint should respond with HTTP 200 status within 10 seconds</li>
              <li>• Failed webhooks will be retried up to 3 times with exponential backoff</li>
              <li>• Event payloads include timestamps, plan details, and usage information</li>
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}