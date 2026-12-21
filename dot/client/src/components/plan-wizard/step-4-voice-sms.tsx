import { useState } from "react";
import { useFormContext } from "react-hook-form";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { usePlanWizard } from "@/hooks/use-plan-wizard";
import { Phone, MessageSquare, PhoneOff, MessageSquareOff, Globe, Bot, Users, ArrowRight, Plus, Trash2, Upload, Mic, Volume2, Wifi, RefreshCw, CheckCircle, XCircle, Loader2 } from "lucide-react";
import StepNavigationButtons from "./step-navigation-buttons";
import { ReadOnlyFieldset, useWizardReadOnly } from "./wizard-readonly-context";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { apiRequest } from "@/lib/queryClient";
import CommunicationsPolicyEditor from "@/components/communications/communications-policy-editor";
import { planCommunicationsSchema } from "@shared/communications-policy";

export default function Step4VoiceSms() {
  const form = useFormContext();
  const { subscriberMode, draftStep } = useWizardReadOnly();
  const { nextStep, prevStep } = usePlanWizard();
  const [routingSyncStatus, setRoutingSyncStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [routingLastSynced, setRoutingLastSynced] = useState<string | null>(null);
  const [routingSyncError, setRoutingSyncError] = useState<string | null>(null);
  const [msgRoutingSyncStatus, setMsgRoutingSyncStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [msgRoutingLastSynced, setMsgRoutingLastSynced] = useState<string | null>(null);
  const [msgRoutingSyncError, setMsgRoutingSyncError] = useState<string | null>(null);
  const [cloneFile, setCloneFile] = useState<File | null>(null);
  const [cloneUploading, setCloneUploading] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

  const handleVoiceCloneUpload = async () => {
    if (!cloneFile) {
      setCloneError("Choose an audio file first.");
      return;
    }
    setCloneUploading(true);
    setCloneError(null);
    try {
      const fd = new FormData();
      fd.append("audio", cloneFile, cloneFile.name);
      fd.append("name", form.getValues("voiceCloneName") || "Custom Plan Voice");
      const res = await fetch("/api/admin/voice-clone", {
        method: "POST",
        credentials: "include",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Voice clone creation failed");
      form.setValue("voiceCloneId", data.voiceId, { shouldDirty: true });
      form.setValue("voiceCloneStatus", "ready", { shouldDirty: true });
      if (!form.getValues("voiceCloneName")) {
        form.setValue("voiceCloneName", data.name, { shouldDirty: true });
      }
      setCloneFile(null);
    } catch (err: any) {
      setCloneError(err?.message || "Voice clone creation failed");
    } finally {
      setCloneUploading(false);
    }
  };

  const handleVoiceCloneRemove = async () => {
    const id = form.getValues("voiceCloneId");
    setCloneError(null);
    if (id) {
      try {
        await apiRequest("DELETE", `/api/admin/voice-clone/${encodeURIComponent(id)}`);
      } catch {
        // Voice may already be gone remotely; clear locally regardless.
      }
    }
    form.setValue("voiceCloneId", "", { shouldDirty: true });
    form.setValue("voiceCloneStatus", "pending", { shouldDirty: true });
  };

  const handleNext = () => {
    nextStep();
  };

  const handleMsgRoutingSync = async () => {
    const endpoint = form.getValues("advancedMessageRoutingEndpoint");
    if (!endpoint) {
      setMsgRoutingSyncStatus("error");
      setMsgRoutingSyncError("Please enter an endpoint URL first.");
      return;
    }
    setMsgRoutingSyncStatus("loading");
    setMsgRoutingSyncError(null);
    try {
      const res = await apiRequest("POST", "/api/advanced-message-routing/ping", { endpoint });
      const data = await res.json();
      if (data.success) {
        setMsgRoutingSyncStatus("success");
        setMsgRoutingLastSynced(new Date().toLocaleString());
        setMsgRoutingSyncError(null);
      } else {
        setMsgRoutingSyncStatus("error");
        setMsgRoutingSyncError(data.error || "Endpoint check failed.");
      }
    } catch (err: any) {
      setMsgRoutingSyncStatus("error");
      setMsgRoutingSyncError(err.message || "Failed to reach endpoint.");
    }
  };

  const handleRoutingSync = async () => {
    const endpoint = form.getValues("advancedCallRoutingEndpoint");
    if (!endpoint) {
      setRoutingSyncStatus("error");
      setRoutingSyncError("Please enter an endpoint URL first.");
      return;
    }
    setRoutingSyncStatus("loading");
    setRoutingSyncError(null);
    try {
      const res = await apiRequest("POST", "/api/advanced-call-routing/ping", { endpoint });
      const data = await res.json();
      if (data.success) {
        setRoutingSyncStatus("success");
        setRoutingLastSynced(new Date().toLocaleString());
        setRoutingSyncError(null);
      } else {
        setRoutingSyncStatus("error");
        setRoutingSyncError(data.error || "Endpoint check failed.");
      }
    } catch (err: any) {
      setRoutingSyncStatus("error");
      setRoutingSyncError(err.message || "Failed to reach endpoint.");
    }
  };

  const voiceType = form.watch('voiceType');
  const smsType = form.watch('smsType');
  const rawCommunications = form.watch("communicationsRouting") ?? {};
  const parsedCommunications = planCommunicationsSchema.safeParse(rawCommunications);
  const comms = parsedCommunications.success ? parsedCommunications.data : rawCommunications as ReturnType<typeof planCommunicationsSchema.parse>;

  return (
    <div className="w-full max-w-4xl mx-auto space-y-8">
      <div className="mb-8">
        <h2 className="text-2xl font-semibold text-foreground mb-2">Step 4 of 6: Voice & SMS Configuration</h2>
        <p className="text-muted-foreground">Configure voice calling and SMS messaging allowances.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Communications Routing & Intelligence</CardTitle>
          <CardDescription>{subscriberMode ? "Explore routing preferences in this draft. Changes are not sent to the network." : "Plan defaults, subscriber-editable sections and channel/AI entitlements."}</CardDescription>
        </CardHeader>
        <CardContent>
          <CommunicationsPolicyEditor
            value={comms.defaults}
            editable={subscriberMode && !draftStep ? comms.editable : undefined}
            onChange={(defaults) => form.setValue("communicationsRouting", { ...comms, defaults }, { shouldDirty: true, shouldValidate: true })}
          />
          <fieldset disabled={subscriberMode && !draftStep} className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label>Subscriber-editable policy sections</Label><div className="flex flex-wrap gap-2">{(["voice","schedule","sms","mms","restrictions","ai","compliance"] as const).map(k=><label key={k} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"><Checkbox checked={comms.editable.includes(k)} onCheckedChange={checked=>form.setValue("communicationsRouting",{...comms,editable:checked?[...comms.editable,k]:comms.editable.filter(x=>x!==k)},{shouldDirty:true})}/>{k}</label>)}</div></div>
            <div className="space-y-2"><Label>Entitled channels and AI uses</Label><div className="flex flex-wrap gap-2">{(["voice","sms","mms"] as const).map(k=><label key={k} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"><Checkbox checked={comms.entitlements.includes(k)} onCheckedChange={checked=>form.setValue("communicationsRouting",{...comms,entitlements:checked?[...comms.entitlements,k]:comms.entitlements.filter(x=>x!==k)},{shouldDirty:true})}/>{k}</label>)}</div><div className="flex flex-wrap gap-2">{(["transcription","summaries","sentiment","topic_tagging","action_items","support_escalation","draft_replies"] as const).map(k=><label key={k} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"><Checkbox checked={comms.aiEntitlements.includes(k)} onCheckedChange={checked=>form.setValue("communicationsRouting",{...comms,aiEntitlements:checked?[...comms.aiEntitlements,k]:comms.aiEntitlements.filter(x=>x!==k)},{shouldDirty:true})}/>{k.replace(/_/g," ")}</label>)}</div></div>
          </fieldset>
        </CardContent>
      </Card>
      <ReadOnlyFieldset className="space-y-8">
      {/* Voice Calling */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Phone className="w-5 h-5 text-primary" />
            Voice Calling
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <FormField
            control={form.control}
            name="voiceType"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <RadioGroup
                    onValueChange={field.onChange}
                    value={field.value}
                    className="grid grid-cols-2 gap-4"
                  >
                    <div className="flex items-start space-x-2 p-4 border rounded-lg">
                      <RadioGroupItem value="NoVoice" id="novoice" />
                      <div className="flex-1 flex flex-col sm:flex-row sm:items-start space-y-2 sm:space-y-0">
                        <div className="flex items-center space-x-2 sm:mr-2">
                          <PhoneOff className="w-4 h-4 text-muted-foreground" />
                        </div>
                        <div>
                          <Label htmlFor="novoice" className="font-medium">No Voice Calling</Label>
                          <p className="text-sm text-muted-foreground">This plan does not include voice</p>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-start space-x-2 p-4 border rounded-lg bg-blue-50 dark:bg-transparent dark:border-blue-800">
                      <RadioGroupItem value="Custom" id="customvoice" />
                      <div className="flex-1 flex flex-col sm:flex-row sm:items-start space-y-2 sm:space-y-0">
                        <div className="flex items-center space-x-2 sm:mr-2">
                          <Phone className="w-4 h-4 text-primary" />
                        </div>
                        <div>
                          <Label htmlFor="customvoice" className="font-medium text-primary">Custom Voice Calling</Label>
                        </div>
                      </div>
                    </div>
                  </RadioGroup>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          {voiceType === "Custom" && (
            <div className="bg-blue-50 dark:bg-transparent dark:border dark:border-blue-800 rounded-lg p-4 space-y-4">
              <div>
                <Label className="text-sm font-medium">Enter a custom value (e.g. 120 min)</Label>
                <FormField
                  control={form.control}
                  name="voiceMinutes"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center space-x-2 mt-2">
                        <FormControl>
                          <Input
                            type="number"
                            placeholder="10000"
                            {...field}
                            onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                          />
                        </FormControl>
                        <span className="text-sm text-muted-foreground">Minutes</span>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                
                <FormField
                  control={form.control}
                  name="markVoiceUnlimited"
                  render={({ field: switchField }) => (
                    <div className="flex items-center space-x-2 mt-3">
                      <Switch
                        checked={switchField.value}
                        onCheckedChange={switchField.onChange}
                      />
                      <Label htmlFor="unlimited" className="text-sm">Mark as Unlimited</Label>
                    </div>
                  )}
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="voiceOverageRate"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm">Overage Rate (per minute)</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          step="0.01"
                          placeholder="0.15"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="voiceFupThreshold"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm">FUP Threshold (minutes)</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          placeholder="10000"
                          {...field}
                          onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : null)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="voiceFupAction"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-sm">FUP Action</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select action" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="Throttle">Throttle to 64kbps</SelectItem>
                        <SelectItem value="Block">Block service</SelectItem>
                        <SelectItem value="ChargeOverage">Charge overage</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="voiceApplyRateInRoaming"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">
                        Apply rate in Roaming
                      </FormLabel>
                    </div>
                  </FormItem>
                )}
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* WiFi Calling */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Wifi className="w-5 h-5 text-blue-500" />
            WiFi Calling
          </CardTitle>
          <CardDescription>
            Allow users to make and receive calls over a Wi-Fi connection when cellular coverage is limited.
            <br />
            (9-1-1 / 1-1-2 calls ALWAYS go over cellular when available roaming, or not)
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <FormField
            control={form.control}
            name="enableWifiCalling"
            render={({ field }) => (
              <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                <div className="space-y-0.5">
                  <FormLabel className="text-base font-medium">Enable WiFi Calling</FormLabel>
                  <p className="text-sm text-muted-foreground">Service is OFF by default</p>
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

          {form.watch('enableWifiCalling') && (
            <div className="bg-blue-50 dark:bg-transparent rounded-lg p-4 border border-blue-100 dark:border-blue-800 animate-in fade-in slide-in-from-top-2 space-y-4">
              <FormField
                control={form.control}
                name="require911Address"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium cursor-pointer">
                        Collect 9-1-1 Address for WiFi Calling
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        User will need to provide the 911 address in Home country
                      </p>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="restrictServiceInRoamCountries"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium cursor-pointer">
                        Restrict service in 'Roam countries'
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        Only allow Wi-Fi calling in 'Home' countries
                      </p>
                    </div>
                  </FormItem>
                )}
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Voicemail */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Phone className="w-5 h-5 text-purple-500" />
            Voicemail Service
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <FormField
            control={form.control}
            name="enableVoicemail"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between">
                  <div>
                    <FormLabel className="text-base font-medium">Enable Voicemail</FormLabel>
                    <p className="text-sm text-muted-foreground">Allow users to receive voicemail messages</p>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />

          {form.watch('enableVoicemail') && (
            <div className="bg-purple-50 dark:bg-transparent dark:border dark:border-purple-800 rounded-lg p-4 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="voicemailStorageDuration"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm">Storage Duration (days)</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          placeholder="30"
                          {...field}
                          onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : null)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="voicemailMaxDuration"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm">Max Message Duration (seconds)</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          placeholder="180"
                          {...field}
                          onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : null)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="voicemailTranscription"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">
                        Enable Voicemail Transcription
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        Automatically transcribe voicemail messages to text
                      </p>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="voicemailNotification"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">
                        SMS Notification on New Voicemail
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        Send SMS notification when a new voicemail is received
                      </p>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="voicemailApplyInRoaming"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">
                        Enable in Roaming
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        Allow voicemail service while roaming
                      </p>
                    </div>
                  </FormItem>
                )}
              />
            </div>
          )}
        </CardContent>
      </Card>
      </ReadOnlyFieldset>

      {/* Advanced Voice Services */}
      <Card className="border-2 border-indigo-200 dark:border-indigo-800 bg-gradient-to-br from-indigo-50/50 to-purple-50/50 dark:bg-none dark:bg-transparent">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bot className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            Advanced Voice Services
            <Badge variant="secondary" className="ml-2 bg-indigo-100 text-indigo-700 dark:bg-transparent dark:text-indigo-300 dark:border-indigo-700">Value Added</Badge>
          </CardTitle>
          <CardDescription>
            Legacy catalog settings are not verified carrier capabilities. Subscribers use Communications Routing & Intelligence above. Additional call-leg usage and cost require provider-specific verification; there is no universal surcharge.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-8">

          <ReadOnlyFieldset>
          {/* Advanced Call Routing */}
          <FormField
            control={form.control}
            name="enableAdvancedCallRouting"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between p-4 bg-background rounded-lg border">
                  <div>
                    <FormLabel className="text-base font-medium">Advanced Call Routing</FormLabel>
                    <p className="text-sm text-muted-foreground">Dot network feature that enables intelligent call features on top of HD voice</p>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />

          {form.watch('enableAdvancedCallRouting') && (
            <div className="bg-background rounded-lg border p-4 space-y-4 ml-0">
              <FormField
                control={form.control}
                name="advancedCallRoutingEndpoint"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Endpoint URL</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="https://api.example.com/call-routing"
                        value={field.value || ""}
                        onChange={field.onChange}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="flex items-center justify-between">
                <div className="text-sm text-muted-foreground">
                  <span className="font-medium">Last endpoint check (not network activation):</span>{" "}
                  {routingLastSynced || "Never"}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleRoutingSync}
                  disabled={subscriberMode || routingSyncStatus === "loading"}
                >
                  {routingSyncStatus === "loading" ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : routingSyncStatus === "success" ? (
                    <CheckCircle className="w-4 h-4 mr-2 text-green-600" />
                  ) : routingSyncStatus === "error" ? (
                    <XCircle className="w-4 h-4 mr-2 text-red-600" />
                  ) : (
                    <RefreshCw className="w-4 h-4 mr-2" />
                  )}
                  {routingSyncStatus === "loading" ? "Checking..." : "Refresh"}
                </Button>
              </div>

              {routingSyncStatus === "success" && (
                <p className="text-sm text-green-600 flex items-center gap-1">
                  <CheckCircle className="w-3.5 h-3.5" />
                  Endpoint is reachable. This does not verify carrier support or activate routing.
                </p>
              )}
              {routingSyncStatus === "error" && routingSyncError && (
                <p className="text-sm text-red-600 flex items-center gap-1">
                  <XCircle className="w-3.5 h-3.5" />
                  {routingSyncError}
                </p>
              )}
            </div>
          )}
          
          </ReadOnlyFieldset>
          <ReadOnlyFieldset className="space-y-8">
          {/* Hunt Group Configuration */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Users className="w-5 h-5 text-indigo-500" />
              <h4 className="font-semibold text-foreground">Hunt Group Configuration</h4>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Route incoming calls through a sequence of destinations before reaching the AI agent. Calls ring each destination for a set time before moving to the next.
            </p>
            
            <FormField
              control={form.control}
              name="enableHuntGroup"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between p-4 bg-background rounded-lg border">
                    <div>
                      <FormLabel className="text-base font-medium">Enable Hunt Group</FormLabel>
                      <p className="text-sm text-muted-foreground">Route calls through multiple destinations before AI fallback</p>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            
            {form.watch('enableHuntGroup') && (
              <div className="bg-background rounded-lg border p-4 space-y-4">
                {/* Visual Call Flow Diagram */}
                <div className="bg-indigo-50 dark:bg-transparent dark:border dark:border-indigo-800 rounded-lg p-4">
                  <h5 className="text-sm font-medium text-indigo-800 dark:text-indigo-200 mb-3">Call Flow</h5>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <div className="flex items-center gap-1 px-3 py-1.5 bg-green-100 text-green-800 dark:bg-transparent dark:text-green-300 dark:border dark:border-green-700 rounded-full">
                      <Phone className="w-3 h-3" />
                      <span>Incoming Call</span>
                    </div>
                    <ArrowRight className="w-4 h-4 text-muted-foreground" />
                    {(form.watch('huntGroupDestinations') as any[] || []).map((dest: any, index: number) => (
                      <div key={index} className="flex items-center gap-2">
                        <div className="px-3 py-1.5 bg-blue-100 text-blue-800 dark:bg-transparent dark:text-blue-300 dark:border dark:border-blue-700 rounded-full">
                          {dest.destination || `Destination ${index + 1}`}
                        </div>
                        <ArrowRight className="w-4 h-4 text-muted-foreground" />
                      </div>
                    ))}
                    <div className="flex items-center gap-1 px-3 py-1.5 bg-purple-100 text-purple-800 dark:bg-transparent dark:text-purple-300 dark:border dark:border-purple-700 rounded-full">
                      <Bot className="w-3 h-3" />
                      <span>AI Voice Agent</span>
                    </div>
                  </div>
                </div>

                {/* Destinations List */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm font-medium">Hunt Group Destinations</Label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const current = form.getValues('huntGroupDestinations') || [];
                        form.setValue('huntGroupDestinations', [
                          ...current,
                          { order: current.length + 1, destination: '', type: 'phone', ringTimeout: 20 }
                        ]);
                      }}
                      className="flex items-center gap-1"
                    >
                      <Plus className="w-4 h-4" />
                      Add Destination
                    </Button>
                  </div>
                  
                  {(form.watch('huntGroupDestinations') as any[] || []).length === 0 ? (
                    <div className="text-center py-6 bg-muted rounded-lg border-2 border-dashed">
                      <Users className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
                      <p className="text-sm text-muted-foreground">No destinations configured</p>
                      <p className="text-xs text-muted-foreground">Calls will go directly to AI Voice Agent</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {(form.watch('huntGroupDestinations') as any[] || []).map((dest: any, index: number) => (
                        <div key={index} className="flex items-center gap-3 p-3 bg-muted rounded-lg">
                          <div className="w-8 h-8 rounded-full bg-indigo-100 dark:bg-transparent dark:border dark:border-indigo-700 flex items-center justify-center text-sm font-medium text-indigo-700 dark:text-indigo-300">
                            {index + 1}
                          </div>
                          <Input
                            placeholder="Phone number or SIP address"
                            value={dest.destination}
                            onChange={(e) => {
                              const current = form.getValues('huntGroupDestinations') as any[];
                              current[index].destination = e.target.value;
                              form.setValue('huntGroupDestinations', [...current]);
                            }}
                            className="flex-1"
                          />
                          <Select
                            value={dest.type}
                            onValueChange={(value) => {
                              const current = form.getValues('huntGroupDestinations') as any[];
                              current[index].type = value;
                              form.setValue('huntGroupDestinations', [...current]);
                            }}
                          >
                            <SelectTrigger className="w-28">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="phone">Phone</SelectItem>
                              <SelectItem value="sip">SIP</SelectItem>
                            </SelectContent>
                          </Select>
                          <div className="flex items-center gap-2">
                            <Input
                              type="number"
                              value={dest.ringTimeout}
                              onChange={(e) => {
                                const current = form.getValues('huntGroupDestinations') as any[];
                                current[index].ringTimeout = parseInt(e.target.value) || 20;
                                form.setValue('huntGroupDestinations', [...current]);
                              }}
                              className="w-16"
                            />
                            <span className="text-xs text-muted-foreground">sec</span>
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              const current = form.getValues('huntGroupDestinations') as any[];
                              form.setValue('huntGroupDestinations', current.filter((_, i) => i !== index));
                            }}
                          >
                            <Trash2 className="w-4 h-4 text-red-500" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <FormField
                  control={form.control}
                  name="huntGroupFallbackToAgent"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0 pt-2">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="text-sm font-medium">
                          Route unanswered calls to AI Voice Agent
                        </FormLabel>
                        <p className="text-xs text-muted-foreground">
                          When no destination answers, automatically connect to the AI agent
                        </p>
                      </div>
                    </FormItem>
                  )}
                />
              </div>
            )}
          </div>

          <div className="border-t border-indigo-200 dark:border-indigo-800 my-4"></div>

          {/* AI Voice Agent Configuration */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Mic className="w-5 h-5 text-purple-500" />
              <h4 className="font-semibold text-foreground">AI Voice Agent</h4>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Configure an AI-powered voice agent that can interact with callers using natural language. Generate greetings from text prompts and customize the agent's behavior.
            </p>
            
            <FormField
              control={form.control}
              name="enableAiVoiceAgent"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between p-4 bg-background rounded-lg border">
                    <div>
                      <FormLabel className="text-base font-medium">Enable AI Voice Agent</FormLabel>
                      <p className="text-sm text-muted-foreground">Interactive AI assistant for incoming calls</p>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            
            {form.watch('enableAiVoiceAgent') && (
              <div className="bg-background rounded-lg border p-4 space-y-6">
                {/* Trigger Configuration */}
                <FormField
                  control={form.control}
                  name="aiVoiceAgentTrigger"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-medium">When to Activate Agent</FormLabel>
                      <FormControl>
                        <RadioGroup
                          onValueChange={field.onChange}
                          value={field.value}
                          className="grid grid-cols-3 gap-3"
                        >
                          <div className={`flex flex-col items-center p-3 border rounded-lg cursor-pointer ${field.value === 'unanswered' ? 'border-purple-500 bg-purple-50 dark:bg-transparent dark:border-purple-400' : ''}`}>
                            <RadioGroupItem value="unanswered" id="trigger-unanswered" className="sr-only" />
                            <Label htmlFor="trigger-unanswered" className="text-center cursor-pointer">
                              <div className="font-medium text-sm">Unanswered Calls</div>
                              <p className="text-xs text-muted-foreground mt-1">After hunt group timeout</p>
                            </Label>
                          </div>
                          <div className={`flex flex-col items-center p-3 border rounded-lg cursor-pointer ${field.value === 'all_calls' ? 'border-purple-500 bg-purple-50 dark:bg-transparent dark:border-purple-400' : ''}`}>
                            <RadioGroupItem value="all_calls" id="trigger-all" className="sr-only" />
                            <Label htmlFor="trigger-all" className="text-center cursor-pointer">
                              <div className="font-medium text-sm">All Calls</div>
                              <p className="text-xs text-muted-foreground mt-1">AI answers every call</p>
                            </Label>
                          </div>
                          <div className={`flex flex-col items-center p-3 border rounded-lg cursor-pointer ${field.value === 'manual' ? 'border-purple-500 bg-purple-50 dark:bg-transparent dark:border-purple-400' : ''}`}>
                            <RadioGroupItem value="manual" id="trigger-manual" className="sr-only" />
                            <Label htmlFor="trigger-manual" className="text-center cursor-pointer">
                              <div className="font-medium text-sm">Manual</div>
                              <p className="text-xs text-muted-foreground mt-1">Caller-activated option</p>
                            </Label>
                          </div>
                        </RadioGroup>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Voice Settings */}
                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="aiVoiceAgentLanguage"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-medium">Language</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Select language" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="en-US">English (US)</SelectItem>
                            <SelectItem value="en-GB">English (UK)</SelectItem>
                            <SelectItem value="es-ES">Spanish (Spain)</SelectItem>
                            <SelectItem value="es-MX">Spanish (Mexico)</SelectItem>
                            <SelectItem value="fr-FR">French</SelectItem>
                            <SelectItem value="de-DE">German</SelectItem>
                            <SelectItem value="pt-BR">Portuguese (Brazil)</SelectItem>
                            <SelectItem value="ja-JP">Japanese</SelectItem>
                            <SelectItem value="zh-CN">Chinese (Mandarin)</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="aiVoiceAgentTone"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-medium">Voice Tone</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Select tone" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="professional">Professional</SelectItem>
                            <SelectItem value="friendly">Friendly</SelectItem>
                            <SelectItem value="casual">Casual</SelectItem>
                            <SelectItem value="formal">Formal</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Greeting Text Prompt */}
                <FormField
                  control={form.control}
                  name="aiVoiceAgentGreeting"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-medium flex items-center gap-2">
                        <Volume2 className="w-4 h-4" />
                        Greeting Script (Text-to-Speech)
                      </FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="Enter the greeting message the AI will speak when answering calls..."
                          className="min-h-[100px]"
                          {...field}
                        />
                      </FormControl>
                      <p className="text-xs text-muted-foreground mt-1">
                        This text will be converted to speech using your configured voice settings
                      </p>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* AI Instructions */}
                <FormField
                  control={form.control}
                  name="aiVoiceAgentInstructions"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-medium flex items-center gap-2">
                        <Bot className="w-4 h-4" />
                        Agent Instructions
                      </FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="Provide instructions for how the AI agent should behave, what information to collect, how to handle common queries..."
                          className="min-h-[80px]"
                          {...field}
                        />
                      </FormControl>
                      <p className="text-xs text-muted-foreground mt-1">
                        Guide the AI on how to handle conversations, what questions to ask, and when to transfer
                      </p>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="border-t pt-4"></div>

                {/* Voice Clone Section */}
                <div className="space-y-4">
                  <div className="flex items-center gap-2">
                    <Mic className="w-4 h-4 text-purple-500" />
                    <h5 className="font-medium text-sm">Custom Voice (Clone)</h5>
                    <Badge variant="outline" className="text-xs">ElevenLabs</Badge>
                  </div>
                  
                  <FormField
                    control={form.control}
                    name="enableVoiceClone"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                        <FormControl>
                          <Checkbox
                            checked={field.value}
                            onCheckedChange={field.onChange}
                          />
                        </FormControl>
                        <div className="space-y-1 leading-none">
                          <FormLabel className="text-sm font-medium">
                            Use custom cloned voice
                          </FormLabel>
                          <p className="text-xs text-muted-foreground">
                            Upload voice samples to create a custom AI voice
                          </p>
                        </div>
                      </FormItem>
                    )}
                  />
                  
                  {form.watch('enableVoiceClone') && (
                    <div className="bg-purple-50 dark:bg-transparent dark:border dark:border-purple-800 rounded-lg p-4 space-y-4">
                      <div className="grid grid-cols-2 gap-4">
                        <FormField
                          control={form.control}
                          name="voiceCloneName"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-sm">Voice Name</FormLabel>
                              <FormControl>
                                <Input placeholder="e.g., Customer Service Voice" {...field} />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        
                        <FormField
                          control={form.control}
                          name="voiceCloneStatus"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-sm">Status</FormLabel>
                              <div className="flex items-center gap-2 h-10">
                                <Badge variant={field.value === 'ready' ? 'default' : 'secondary'}>
                                  {field.value === 'ready' ? 'Ready' : field.value === 'processing' ? 'Processing...' : 'Pending'}
                                </Badge>
                              </div>
                            </FormItem>
                          )}
                        />
                      </div>

                      {form.watch("voiceCloneId") ? (
                        <div className="rounded-lg border border-purple-200 dark:border-purple-800 bg-white dark:bg-transparent p-4 flex items-center justify-between gap-3 flex-wrap">
                          <div className="flex items-center gap-2">
                            <CheckCircle className="w-4 h-4 text-emerald-500" />
                            <span className="text-sm font-medium">
                              {form.watch("voiceCloneName") || "Custom Plan Voice"}
                            </span>
                            <Badge>Ready</Badge>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={subscriberMode} onClick={handleVoiceCloneRemove}
                            data-testid="button-wizard-clone-remove"
                          >
                            <Trash2 className="w-4 h-4 mr-2" />
                            Remove Clone
                          </Button>
                        </div>
                      ) : (
                        <div className="border-2 border-dashed border-purple-300 dark:border-purple-700 rounded-lg p-6 text-center">
                          <Upload className="w-8 h-8 text-purple-400 mx-auto mb-2" />
                          <p className="text-sm text-purple-700 dark:text-purple-200 font-medium">Upload a Voice Sample</p>
                          <p className="text-xs text-purple-600 dark:text-purple-300 mt-1">
                            Upload at least one minute of clear speech from the voice you want to clone
                          </p>
                          <div className="mt-3 flex flex-col items-center gap-2">
                            <Input
                              type="file"
                              accept="audio/*"
                              className="max-w-xs"
                              onChange={(e) => setCloneFile(e.target.files?.[0] || null)}
                              data-testid="input-wizard-clone-file"
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={subscriberMode || !cloneFile || cloneUploading}
                              onClick={handleVoiceCloneUpload}
                              data-testid="button-wizard-clone-upload"
                            >
                              {cloneUploading ? (
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                              ) : (
                                <Upload className="w-4 h-4 mr-2" />
                              )}
                              {cloneUploading ? "Creating clone..." : "Create Voice Clone"}
                            </Button>
                          </div>
                          {cloneError && (
                            <p className="text-xs text-destructive mt-2">{cloneError}</p>
                          )}
                          <p className="text-xs text-muted-foreground mt-2">
                            Powered by ElevenLabs Instant Voice Cloning
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </ReadOnlyFieldset>
        </CardContent>
      </Card>

      <ReadOnlyFieldset className="space-y-8">
      {/* International Calling */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Globe className="w-5 h-5 text-orange-500" />
            International Calling (IDD)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <FormField
            control={form.control}
            name="enableIdd"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between">
                  <div>
                    <FormLabel className="text-base font-medium">Enable International Calling</FormLabel>
                    <p className="text-sm text-muted-foreground">Allow calls to international numbers</p>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />

          {form.watch('enableIdd') && (
            <div className="bg-orange-50 dark:bg-transparent dark:border dark:border-orange-800 rounded-lg p-4 space-y-4">
              <FormField
                control={form.control}
                name="iddZones"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-sm font-medium">IDD Zone Configuration</FormLabel>
                    <FormControl>
                      <Select onValueChange={(value) => field.onChange([{ zone: value, rate: 0 }])} value={field.value?.[0]?.zone}>
                        <SelectTrigger>
                          <SelectValue placeholder="Select IDD zone" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Zone1">Zone 1 - USA, Canada</SelectItem>
                          <SelectItem value="Zone2">Zone 2 - Europe, Australia</SelectItem>
                          <SelectItem value="Zone3">Zone 3 - Asia Pacific</SelectItem>
                          <SelectItem value="Zone4">Zone 4 - Middle East, Africa</SelectItem>
                          <SelectItem value="Zone5">Zone 5 - South America</SelectItem>
                          <SelectItem value="Zone6">Zone 6 - Global</SelectItem>
                          <SelectItem value="Custom">Configure own IDD zone</SelectItem>
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {form.watch('iddZones')?.[0]?.zone === 'Custom' && (
                <div className="bg-background rounded-lg p-4 border space-y-3">
                  <Label className="text-sm font-medium">Custom Zone Countries</Label>
                  <Textarea
                    placeholder="Enter country codes separated by commas (e.g., +44, +49, +33)"
                    onChange={(e) => {
                      const countries = e.target.value.split(',').map(c => c.trim()).filter(c => c);
                      form.setValue('iddCustomZone', { countries });
                    }}
                    className="min-h-[80px]"
                  />
                  <p className="text-xs text-muted-foreground">Add the country dialing codes you want to include in your custom zone</p>
                </div>
              )}

              <Button
                type="button"
                variant="link"
                className="text-red-600 p-0 h-auto text-sm"
                onClick={() => {
                  const dialog = document.getElementById('restricted-destinations-dialog');
                  if (dialog) (dialog as any).showModal();
                }}
              >
                View restricted by policy destinations
              </Button>

              <dialog id="restricted-destinations-dialog" className="rounded-lg p-6 max-w-md shadow-xl">
                <div className="space-y-4">
                  <h3 className="text-lg font-semibold">Restricted Destinations</h3>
                  <p className="text-sm text-muted-foreground">The following destinations are restricted by policy and cannot be called:</p>
                  <ul className="space-y-2">
                    <li className="flex items-center gap-2 text-sm">
                      <span className="w-2 h-2 bg-red-500 rounded-full"></span>
                      North Korea (+850)
                    </li>
                    <li className="flex items-center gap-2 text-sm">
                      <span className="w-2 h-2 bg-red-500 rounded-full"></span>
                      Iran (+98)
                    </li>
                    <li className="flex items-center gap-2 text-sm">
                      <span className="w-2 h-2 bg-red-500 rounded-full"></span>
                      Cuba (+53)
                    </li>
                    <li className="flex items-center gap-2 text-sm">
                      <span className="w-2 h-2 bg-red-500 rounded-full"></span>
                      Russia (+7)
                    </li>
                  </ul>
                  <p className="text-xs text-muted-foreground">Contact admin for more details or to request changes.</p>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const dialog = document.getElementById('restricted-destinations-dialog');
                      if (dialog) (dialog as any).close();
                    }}
                  >
                    Close
                  </Button>
                </div>
              </dialog>

              <FormField
                control={form.control}
                name="iddRate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-sm">Rate per minute ($)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        step="0.01"
                        placeholder="0.25"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="iddMinutes"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm">Included IDD Minutes</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          placeholder="0"
                          {...field}
                          onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : 0)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="iddOveragePolicy"
                  render={({ field }) => (
                    <FormItem className="space-y-3">
                      <FormLabel className="text-sm">Overage Policy</FormLabel>
                      <FormControl>
                        <RadioGroup
                          onValueChange={field.onChange}
                          value={field.value}
                          className="flex flex-col space-y-2"
                        >
                          <div className="flex items-center space-x-3 space-y-0">
                            <FormControl>
                              <RadioGroupItem value="charge" />
                            </FormControl>
                            <FormLabel className="font-normal cursor-pointer">
                              Charge
                            </FormLabel>
                            {field.value === 'charge' && (
                              <FormField
                                control={form.control}
                                name="iddOverageRate"
                                render={({ field: rateField }) => (
                                  <div className="flex items-center space-x-2 ml-2">
                                    <Input
                                      type="number"
                                      step="0.01"
                                      className="w-24 h-8"
                                      placeholder="0.50"
                                      {...rateField}
                                    />
                                    <span className="text-xs text-muted-foreground">/ min</span>
                                  </div>
                                )}
                              />
                            )}
                          </div>
                          <div className="flex items-center space-x-3 space-y-0">
                            <FormControl>
                              <RadioGroupItem value="deny" />
                            </FormControl>
                            <FormLabel className="font-normal cursor-pointer">
                              Deny & Notify
                            </FormLabel>
                          </div>
                        </RadioGroup>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {form.watch('iddOveragePolicy') === 'deny' && (
                <div className="mt-4 space-y-4 bg-background p-4 rounded-lg border border-orange-100 dark:border-orange-800">
                  <div className="grid grid-cols-2 gap-6">
                    {/* IVR Notification */}
                    <div className="space-y-4">
                      <FormField
                        control={form.control}
                        name="iddDenyNotifyIvr"
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center space-x-3 space-y-0">
                            <FormControl>
                              <Checkbox
                                checked={field.value}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <FormLabel className="text-sm font-medium cursor-pointer">
                              IVR Notification
                            </FormLabel>
                          </FormItem>
                        )}
                      />
                      
                      {form.watch('iddDenyNotifyIvr') && (
                        <FormField
                          control={form.control}
                          name="iddDenyIvrAudioUrl"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-muted-foreground">Audio File URL</FormLabel>
                              <div className="flex gap-2">
                                <FormControl>
                                  <Input placeholder="https://example.com/audio.mp3" {...field} />
                                </FormControl>
                                <Button type="button" variant="outline" size="icon" className="shrink-0">
                                  <Upload className="w-4 h-4" />
                                </Button>
                              </div>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      )}
                    </div>

                    {/* SMS Notification */}
                    <div className="space-y-4">
                      <FormField
                        control={form.control}
                        name="iddDenyNotifySms"
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center space-x-3 space-y-0">
                            <FormControl>
                              <Checkbox
                                checked={field.value}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                            <FormLabel className="text-sm font-medium cursor-pointer">
                              SMS Notification
                            </FormLabel>
                          </FormItem>
                        )}
                      />

                      {form.watch('iddDenyNotifySms') && (
                        <FormField
                          control={form.control}
                          name="iddDenySmsMessage"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-muted-foreground">SMS Message</FormLabel>
                              <FormControl>
                                <Textarea 
                                  className="h-20 resize-none text-xs" 
                                  maxLength={160}
                                  placeholder="Sorry this call cannot be completed. Contact your service provider."
                                  {...field} 
                                />
                              </FormControl>
                              <div className="flex justify-between text-[10px] text-muted-foreground">
                                <span>{(field.value || "").length}/160</span>
                              </div>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="bg-orange-100 dark:bg-transparent dark:border dark:border-orange-800 rounded-lg p-4 space-y-4">
                <h5 className="font-medium text-orange-800 dark:text-orange-200">IDD Routing Configuration</h5>

                <FormField
                  control={form.control}
                  name="iddFromHomeCountry"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="text-sm font-medium">
                          Allow calls to international numbers from Home
                        </FormLabel>
                        <p className="text-xs text-muted-foreground">
                          Enable international calling when user is in their home country
                        </p>
                      </div>
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="iddViaHomeWhileRoaming"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="text-sm font-medium">
                          Allow calls to international numbers in Roaming (4G/LTE only)
                        </FormLabel>
                        <p className="text-xs text-muted-foreground">
                          Route international calls through home country network while roaming
                        </p>
                      </div>
                    </FormItem>
                  )}
                />
              </div>

              {/* IDD Advanced Options */}
              <div className="border-t pt-4 space-y-4">
                <h5 className="font-medium text-orange-800 dark:text-orange-200">IDD Advanced Options</h5>

                {/* After Call Summary */}
                <FormField
                  control={form.control}
                  name="iddAfterCallSummary"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="text-sm font-medium">
                          After call summary
                        </FormLabel>
                        <p className="text-xs text-muted-foreground">
                          Send a summary after each international call with duration and cost
                        </p>
                      </div>
                    </FormItem>
                  )}
                />

                {form.watch('iddAfterCallSummary') && (
                  <div className="ml-6 space-y-3 bg-background rounded-lg p-3 border">
                    <FormField
                      control={form.control}
                      name="iddAfterCallDelivery"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm">Delivery Method</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder="Select delivery method" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="webhook">Webhook</SelectItem>
                              <SelectItem value="sms">SMS</SelectItem>
                              <SelectItem value="email">Email</SelectItem>
                              <SelectItem value="both">SMS + Email</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    {(form.watch('iddAfterCallDelivery') === 'webhook') && (
                      <FormField
                        control={form.control}
                        name="iddAfterCallWebhookUrl"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-sm">Webhook URL</FormLabel>
                            <FormControl>
                              <Input placeholder="https://your-webhook-url.com/idd-summary" {...field} />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}

                    {(form.watch('iddAfterCallDelivery') === 'email' || form.watch('iddAfterCallDelivery') === 'both') && (
                      <FormField
                        control={form.control}
                        name="iddAfterCallEmail"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-sm">Email Address</FormLabel>
                            <FormControl>
                              <Input type="email" placeholder="notifications@example.com" {...field} />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                  </div>
                )}

                {/* Integrate with pricing MCP server */}
                <FormField
                  control={form.control}
                  name="iddIntegratePricingMcp"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="text-sm font-medium">
                          Integrate with pricing MCP server
                        </FormLabel>
                        <p className="text-xs text-muted-foreground">
                          Enable real-time pricing updates from MCP server
                        </p>
                      </div>
                    </FormItem>
                  )}
                />

                {/* Integrate with external Product catalog */}
                <FormField
                  control={form.control}
                  name="iddIntegrateProductCatalog"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="text-sm font-medium">
                          Integrate with external Product catalog (i.e. Stripe)
                        </FormLabel>
                        <p className="text-xs text-muted-foreground">
                          Sync IDD pricing with external product catalog
                        </p>
                      </div>
                    </FormItem>
                  )}
                />

                {form.watch('iddIntegrateProductCatalog') && (
                  <div className="ml-6">
                    <FormField
                      control={form.control}
                      name="iddProductCatalogProvider"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm">Provider</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger className="w-48">
                                <SelectValue placeholder="Select provider" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="stripe">Stripe</SelectItem>
                              <SelectItem value="other">Other</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                )}

                {/* High rate notification */}
                <FormField
                  control={form.control}
                  name="iddHighRateNotification"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="text-sm font-medium">
                          Inform user pre-call of any destinations above threshold
                        </FormLabel>
                        <p className="text-xs text-muted-foreground">
                          Notify users before calling expensive destinations
                        </p>
                      </div>
                    </FormItem>
                  )}
                />

                {form.watch('iddHighRateNotification') && (
                  <div className="ml-6 space-y-3 bg-background rounded-lg p-3 border">
                    <div className="flex items-center gap-3">
                      <FormField
                        control={form.control}
                        name="iddHighRateThreshold"
                        render={({ field }) => (
                          <FormItem className="flex-1">
                            <FormLabel className="text-sm">Threshold ($/min)</FormLabel>
                            <FormControl>
                              <Input
                                type="number"
                                step="0.01"
                                placeholder="1.00"
                                {...field}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      <FormField
                        control={form.control}
                        name="iddHighRateNotifyMethod"
                        render={({ field }) => (
                          <FormItem className="flex-1">
                            <FormLabel className="text-sm">Notify Method</FormLabel>
                            <Select onValueChange={field.onChange} value={field.value}>
                              <FormControl>
                                <SelectTrigger>
                                  <SelectValue placeholder="Select method" />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                <SelectItem value="sms">SMS</SelectItem>
                                <SelectItem value="webhook">Webhook</SelectItem>
                              </SelectContent>
                            </Select>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>

                    {form.watch('iddHighRateNotifyMethod') === 'webhook' && (
                      <FormField
                        control={form.control}
                        name="iddHighRateWebhookUrl"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-sm">Webhook URL</FormLabel>
                            <FormControl>
                              <Input placeholder="https://your-webhook-url.com/high-rate" {...field} />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* SMS Messaging */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-primary" />
            Global SMS Messaging
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <FormField
            control={form.control}
            name="smsType"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <RadioGroup
                    onValueChange={field.onChange}
                    value={field.value}
                    className="grid grid-cols-1 md:grid-cols-2 gap-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center space-y-2 sm:space-y-0 sm:space-x-2 p-4 border rounded-lg">
                      <div className="flex items-center space-x-2">
                        <RadioGroupItem value="NoSMS" id="nosms" />
                        <MessageSquareOff className="w-4 h-4 text-muted-foreground" />
                      </div>
                      <div className="flex-1">
                        <Label htmlFor="nosms" className="font-medium">No SMS Messages</Label>
                        <p className="text-sm text-muted-foreground">This plan does not include SMS</p>
                      </div>
                    </div>
                    <div className="flex flex-col space-y-3 p-4 border rounded-lg bg-green-50 dark:bg-transparent dark:border-green-800">
                      <div className="flex flex-col sm:flex-row sm:items-center space-y-2 sm:space-y-0 sm:space-x-2">
                        <div className="flex items-center space-x-2">
                          <RadioGroupItem value="Custom" id="customsms" />
                          <MessageSquare className="w-4 h-4 text-green-600 dark:text-green-400" />
                        </div>
                        <div className="flex-1">
                          <Label htmlFor="customsms" className="font-medium text-green-700 dark:text-green-300">Custom SMS</Label>
                        </div>
                      </div>
                      <FormField
                        control={form.control}
                        name="markSmsUnlimited"
                        render={({ field: switchField }) => (
                          <div className="flex items-center space-x-2">
                            <Switch
                              checked={switchField.value}
                              onCheckedChange={switchField.onChange}
                            />
                            <Label htmlFor="smsunlimited" className="text-sm">Mark as Unlimited</Label>
                          </div>
                        )}
                      />
                    </div>
                  </RadioGroup>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          {smsType === "Custom" && (
            <div className="bg-green-50 dark:bg-transparent dark:border dark:border-green-800 rounded-lg p-4 space-y-4">
              <div>
                <Label className="text-sm font-medium">Enter a custom value (e.g. 300 SMS)</Label>
                <FormField
                  control={form.control}
                  name="smsCount"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center space-x-2 mt-2">
                        <FormControl>
                          <Input
                            type="number"
                            placeholder="10000"
                            {...field}
                            onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                          />
                        </FormControl>
                        <span className="text-sm text-muted-foreground">SMS</span>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="smsOverageRate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-sm">Overage Rate (per SMS)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        step="0.01"
                        placeholder="0.05"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="smsApplyRateInRoaming"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                    <FormControl>
                      <Checkbox
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-medium">
                        Apply rate in Roaming
                      </FormLabel>
                    </div>
                  </FormItem>
                )}
              />
            </div>
          )}

          {/* Advanced Message Routing */}
          <FormField
            control={form.control}
            name="enableAdvancedMessageRouting"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between p-4 bg-background rounded-lg border">
                  <div>
                    <FormLabel className="text-base font-medium">Advanced Message Routing</FormLabel>
                    <p className="text-sm text-muted-foreground">Route SMS messages securely to an additional endpoint for processing, logging, or compliance</p>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />

          {form.watch('enableAdvancedMessageRouting') && (
            <div className="bg-background rounded-lg border p-4 space-y-4 ml-0">
              <p className="text-sm text-muted-foreground">
                Messages will be securely forwarded to this endpoint in real time. The endpoint receives a JSON payload containing the message metadata (sender, recipient, timestamp) and content. Use this to integrate with external compliance, archival, or analytics systems.
              </p>
              <FormField
                control={form.control}
                name="advancedMessageRoutingEndpoint"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Endpoint URL</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="https://api.example.com/sms-routing"
                        value={field.value || ""}
                        onChange={field.onChange}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="flex items-center justify-between">
                <div className="text-sm text-muted-foreground">
                  <span className="font-medium">Last endpoint check (not network activation):</span>{" "}
                  {msgRoutingLastSynced || "Never"}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleMsgRoutingSync}
                  disabled={subscriberMode || msgRoutingSyncStatus === "loading"}
                >
                  {msgRoutingSyncStatus === "loading" ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : msgRoutingSyncStatus === "success" ? (
                    <CheckCircle className="w-4 h-4 mr-2 text-green-600" />
                  ) : msgRoutingSyncStatus === "error" ? (
                    <XCircle className="w-4 h-4 mr-2 text-red-600" />
                  ) : (
                    <RefreshCw className="w-4 h-4 mr-2" />
                  )}
                  {msgRoutingSyncStatus === "loading" ? "Checking..." : "Test Connection"}
                </Button>
              </div>

              {msgRoutingSyncStatus === "success" && (
                <p className="text-sm text-green-600 flex items-center gap-1">
                  <CheckCircle className="w-3.5 h-3.5" />
                  Endpoint is reachable. This does not verify carrier support or activate routing.
                </p>
              )}
              {msgRoutingSyncStatus === "error" && msgRoutingSyncError && (
                <p className="text-sm text-red-600 flex items-center gap-1">
                  <XCircle className="w-3.5 h-3.5" />
                  {msgRoutingSyncError}
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      </ReadOnlyFieldset>

      {/* Navigation Buttons */}
      <StepNavigationButtons currentStep={4} />
    </div>
  );
}