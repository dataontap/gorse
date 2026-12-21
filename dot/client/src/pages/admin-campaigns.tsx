import { useState, useMemo } from "react";
import { DecisionRationaleDialog, type DecisionRationale } from "@/components/DecisionRationaleDialog";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import {
  Megaphone, Search, Plus, Trash2, Loader2, ArrowLeft, Calendar,
  Play, Pause, CheckCircle, Archive, Clock, Users, Target, Tag,
  ChevronRight, RefreshCw, History, Globe, Shield, Filter,
  Send, Edit, Eye, Mail, Bell, MessageSquare, FileText, LayoutTemplate, Bot,
  Save, X, Copy, Zap, Sparkles, BarChart3, Webhook, Image,
  MousePointer, Activity, AlertCircle, Phone, Smartphone,
  CheckCircle2, XCircle
} from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";
import type { Campaign, CampaignAudience, CampaignAuditLogEntry, Group, Promotion, PromoCode } from "@shared/schema";

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: any }> = {
  draft: { label: "Draft", color: "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300", icon: Clock },
  scheduled: { label: "Scheduled", color: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-300", icon: Calendar },
  active: { label: "Active", color: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300", icon: Play },
  paused: { label: "Paused", color: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-300", icon: Pause },
  completed: { label: "Completed", color: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-300", icon: CheckCircle },
  archived: { label: "Archived", color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-300", icon: Archive },
};

const TRANSITIONS: Record<string, string[]> = {
  draft: ["scheduled", "archived"],
  scheduled: ["active", "draft", "archived"],
  active: ["paused", "completed", "archived"],
  paused: ["active", "completed", "archived"],
  completed: ["archived"],
  archived: [],
};

const TRANSITION_LABELS: Record<string, { label: string; icon: any; variant: string }> = {
  scheduled: { label: "Schedule", icon: Calendar, variant: "default" },
  active: { label: "Activate", icon: Play, variant: "default" },
  paused: { label: "Pause", icon: Pause, variant: "secondary" },
  completed: { label: "Complete", icon: CheckCircle, variant: "secondary" },
  archived: { label: "Archive", icon: Archive, variant: "destructive" },
  draft: { label: "Back to Draft", icon: RefreshCw, variant: "outline" },
};

const PROMOTION_TYPES = [
  { value: "percentage_discount", label: "Percentage Discount", icon: "%" },
  { value: "fixed_discount", label: "Fixed Discount", icon: "$" },
  { value: "bonus_data", label: "Bonus Data", icon: "📶" },
  { value: "free_trial", label: "Free Trial", icon: "🎁" },
  { value: "plan_upgrade", label: "Plan Upgrade", icon: "⬆" },
  { value: "feature_unlock", label: "Feature Unlock", icon: "🔓" },
  { value: "loyalty_reward", label: "Loyalty Reward", icon: "⭐" },
  { value: "referral_bonus", label: "Referral Bonus", icon: "🤝" },
  { value: "bundle", label: "Bundle Deal", icon: "📦" },
];

const USAGE_TYPES = [
  { value: "single_use", label: "Single Use (one-time per user)" },
  { value: "multi_use", label: "Multi Use (limited per user)" },
  { value: "unlimited", label: "Unlimited (no per-user limit)" },
];

const TEMPLATE_VARIABLES = [
  { key: "{{subscriber.name}}", description: "Subscriber's name" },
  { key: "{{subscriber.email}}", description: "Subscriber's email" },
  { key: "{{campaign.name}}", description: "Campaign name" },
  { key: "{{promo.code}}", description: "Promo code" },
  { key: "{{promo.value}}", description: "Promo value" },
  { key: "{{plan.name}}", description: "Plan name" },
  { key: "{{plan.price}}", description: "Plan price" },
  { key: "{{plan.data}}", description: "Plan data (GB)" },
];

interface CampaignFormData {
  name: string;
  description: string;
  type: string;
  status: string;
  channel: string;
  content: string;
  targetAudience: string;
  metadata: Record<string, unknown>;
  channelConfig?: Record<string, unknown> | null;
  templateId?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
}

interface AIDraft {
  name: string;
  description: string;
  type: string;
  channel: string;
  content: string;
  targetAudience: string;
  suggestedSchedule: string;
  metadata: Record<string, unknown>;
}

function StatusBadge({ status }: { status: string }) {
  const config = STATUS_CONFIG[status] || STATUS_CONFIG.draft;
  const Icon = config.icon;
  return (
    <Badge className={`${config.color} hover:${config.color} gap-1`}>
      <Icon className="h-3 w-3" />
      {config.label}
    </Badge>
  );
}

function AudienceSelector({
  campaignId,
  currentAudience,
  onSave,
}: {
  campaignId: string;
  currentAudience?: CampaignAudience;
  onSave: () => void;
}) {
  const { toast } = useToast();
  const [audienceType, setAudienceType] = useState(currentAudience?.audienceType || "all_subscribers");
  const [selectedGroups, setSelectedGroups] = useState<string[]>(
    (currentAudience?.filters as any)?.groupIds || []
  );
  const [selectedRoles, setSelectedRoles] = useState<string[]>(
    (currentAudience?.filters as any)?.roles || []
  );
  const [selectedCountries, setSelectedCountries] = useState<string[]>(
    (currentAudience?.filters as any)?.countries || []
  );
  const [selectedPlans, setSelectedPlans] = useState<string[]>(
    (currentAudience?.filters as any)?.planEligibilities || []
  );
  const [combineMode, setCombineMode] = useState<string>(
    (currentAudience?.filters as any)?.combineMode || "AND"
  );
  const [estimatedReach, setEstimatedReach] = useState(currentAudience?.estimatedReach || 0);
  const [isEstimating, setIsEstimating] = useState(false);

  const { data: groupsList } = useQuery<Group[]>({
    queryKey: ["/api/crm/groups"],
    queryFn: async () => {
      const res = await fetch("/api/crm/groups");
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
  });

  const roles = ["user", "tester", "admin", "owner", "agent"];
  const planEligibilities = ["Individual", "Pooled", "Shared"];
  const countries = ["US", "CA", "MX", "GB", "DE", "FR", "JP", "AU", "BR", "IN"];

  const buildFilters = () => {
    const filters: any = { audienceType, combineMode };
    if (selectedGroups.length > 0) filters.groupIds = selectedGroups;
    if (selectedRoles.length > 0) filters.roles = selectedRoles;
    if (selectedCountries.length > 0) filters.countries = selectedCountries;
    if (selectedPlans.length > 0) filters.planEligibilities = selectedPlans;
    return filters;
  };

  const handleEstimate = async () => {
    setIsEstimating(true);
    try {
      const res = await fetch("/api/campaigns/estimate-audience", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(buildFilters()),
      });
      const data = await res.json();
      setEstimatedReach(data.estimatedReach || 0);
    } catch {
      toast({ title: "Failed to estimate audience", variant: "destructive" });
    } finally {
      setIsEstimating(false);
    }
  };

  const saveMutation = useMutation({
    mutationFn: () =>
      apiRequest("POST", `/api/campaigns/${campaignId}/audiences`, {
        audienceType,
        filters: buildFilters(),
        estimatedReach,
      }),
    onSuccess: () => {
      toast({ title: "Audience saved" });
      onSave();
    },
    onError: (err: Error) => {
      toast({ title: "Failed to save audience", description: err.message, variant: "destructive" });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          <Target className="h-5 w-5 text-indigo-500" />
          Audience Targeting
        </CardTitle>
        <CardDescription>Define who should receive this campaign</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label>Audience Type</Label>
          <Select value={audienceType} onValueChange={(v) => { setAudienceType(v); }}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all_subscribers">All Subscribers</SelectItem>
              <SelectItem value="by_group">By Group</SelectItem>
              <SelectItem value="by_plan">By Plan Eligibility</SelectItem>
              <SelectItem value="by_country">By Country</SelectItem>
              <SelectItem value="by_role">By Role</SelectItem>
              <SelectItem value="custom">Custom (Multiple Filters)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {(audienceType === "by_group" || audienceType === "custom") && (
          <div className="space-y-2">
            <Label className="flex items-center gap-1"><Users className="h-4 w-4" /> Groups</Label>
            <div className="grid grid-cols-2 gap-2 max-h-32 overflow-y-auto border rounded-md p-2">
              {groupsList?.map((group) => (
                <label key={group.id} className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={selectedGroups.includes(group.id)}
                    onCheckedChange={(checked) => {
                      setSelectedGroups((prev) =>
                        checked ? [...prev, group.id] : prev.filter((id) => id !== group.id)
                      );
                    }}
                  />
                  {group.name}
                </label>
              )) || <p className="text-sm text-muted-foreground">No groups available</p>}
            </div>
          </div>
        )}

        {(audienceType === "by_plan" || audienceType === "custom") && (
          <div className="space-y-2">
            <Label className="flex items-center gap-1"><Shield className="h-4 w-4" /> Plan Eligibility</Label>
            <div className="flex flex-wrap gap-2">
              {planEligibilities.map((plan) => (
                <label key={plan} className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={selectedPlans.includes(plan)}
                    onCheckedChange={(checked) => {
                      setSelectedPlans((prev) =>
                        checked ? [...prev, plan] : prev.filter((p) => p !== plan)
                      );
                    }}
                  />
                  {plan}
                </label>
              ))}
            </div>
          </div>
        )}

        {(audienceType === "by_country" || audienceType === "custom") && (
          <div className="space-y-2">
            <Label className="flex items-center gap-1"><Globe className="h-4 w-4" /> Countries</Label>
            <div className="flex flex-wrap gap-2">
              {countries.map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={selectedCountries.includes(c)}
                    onCheckedChange={(checked) => {
                      setSelectedCountries((prev) =>
                        checked ? [...prev, c] : prev.filter((x) => x !== c)
                      );
                    }}
                  />
                  {c}
                </label>
              ))}
            </div>
          </div>
        )}

        {(audienceType === "by_role" || audienceType === "custom") && (
          <div className="space-y-2">
            <Label className="flex items-center gap-1"><Shield className="h-4 w-4" /> Roles</Label>
            <div className="flex flex-wrap gap-2">
              {roles.map((role) => (
                <label key={role} className="flex items-center gap-2 text-sm cursor-pointer capitalize">
                  <Checkbox
                    checked={selectedRoles.includes(role)}
                    onCheckedChange={(checked) => {
                      setSelectedRoles((prev) =>
                        checked ? [...prev, role] : prev.filter((r) => r !== role)
                      );
                    }}
                  />
                  {role}
                </label>
              ))}
            </div>
          </div>
        )}

        {audienceType === "custom" && (
          <div className="space-y-2">
            <Label className="flex items-center gap-1"><Filter className="h-4 w-4" /> Combine Mode</Label>
            <Select value={combineMode} onValueChange={setCombineMode}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="AND">AND (all match)</SelectItem>
                <SelectItem value="OR">OR (any match)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}

        <Separator />

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={handleEstimate} disabled={isEstimating}>
              {isEstimating ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Users className="h-4 w-4 mr-1" />}
              Estimate Reach
            </Button>
            <div className="text-sm">
              Estimated reach: <span className="font-bold text-indigo-600 dark:text-indigo-400">{estimatedReach.toLocaleString()}</span> subscribers
            </div>
          </div>
          <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending} size="sm">
            {saveMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            Save Audience
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SchedulingControls({
  campaign,
  onSave,
}: {
  campaign: Campaign;
  onSave: () => void;
}) {
  const { toast } = useToast();
  const [scheduleType, setScheduleType] = useState(campaign.scheduleType || "one_time");
  const [recurrence, setRecurrence] = useState(campaign.recurrence || "daily");
  const [cronExpression, setCronExpression] = useState(campaign.cronExpression || "");
  const [scheduledAt, setScheduledAt] = useState(
    campaign.scheduledAt ? new Date(campaign.scheduledAt).toISOString().slice(0, 16) : ""
  );
  const [startDate, setStartDate] = useState(
    campaign.startDate ? new Date(campaign.startDate).toISOString().slice(0, 16) : ""
  );
  const [endDate, setEndDate] = useState(
    campaign.endDate ? new Date(campaign.endDate).toISOString().slice(0, 16) : ""
  );

  const saveMutation = useMutation({
    mutationFn: () =>
      apiRequest("PUT", `/api/campaigns/${campaign.id}`, {
        scheduleType,
        recurrence: scheduleType === "recurring" ? recurrence : null,
        cronExpression: scheduleType === "recurring" && recurrence === "custom" ? cronExpression : null,
        scheduledAt: scheduledAt || null,
        startDate: startDate || null,
        endDate: endDate || null,
      }),
    onSuccess: () => {
      toast({ title: "Schedule saved" });
      queryClient.invalidateQueries({ queryKey: ["/api/campaigns", campaign.id] });
      onSave();
    },
    onError: (err: Error) => {
      toast({ title: "Failed to save schedule", description: err.message, variant: "destructive" });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          <Calendar className="h-5 w-5 text-blue-500" />
          Scheduling
        </CardTitle>
        <CardDescription>Set when this campaign runs</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label>Schedule Type</Label>
          <Select value={scheduleType} onValueChange={setScheduleType}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="one_time">One-time</SelectItem>
              <SelectItem value="recurring">Recurring</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {scheduleType === "one_time" && (
          <div className="space-y-2">
            <Label>Scheduled Date & Time</Label>
            <Input type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
          </div>
        )}

        {scheduleType === "recurring" && (
          <>
            <div className="space-y-2">
              <Label>Recurrence</Label>
              <Select value={recurrence} onValueChange={setRecurrence}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="weekly">Weekly</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="custom">Custom (Cron)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {recurrence === "custom" && (
              <div className="space-y-2">
                <Label>Cron Expression</Label>
                <Input
                  placeholder="e.g., 0 9 * * 1 (every Monday at 9am)"
                  value={cronExpression}
                  onChange={(e) => setCronExpression(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">Standard cron format: minute hour day month weekday</p>
              </div>
            )}
          </>
        )}

        <Separator />

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Start Date (Validity Window)</Label>
            <Input type="datetime-local" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>End Date (Validity Window)</Label>
            <Input type="datetime-local" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
        </div>

        <div className="flex justify-end">
          <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending} size="sm">
            {saveMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            Save Schedule
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function AICampaignBuilder({ onSave }: { onSave: (draft: CampaignFormData) => void }) {
  const { toast } = useToast();
  const [messages, setMessages] = useState<{ role: string; content: string }[]>([]);
  const [input, setInput] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [draft, setDraft] = useState<AIDraft | null>(null);

  const handleSend = async () => {
    if (!input.trim() || isGenerating) return;
    const userMessage = input.trim();
    setInput("");
    setMessages((prev) => [...prev, { role: "user", content: userMessage }]);
    setIsGenerating(true);
    try {
      const res = await apiRequest("POST", "/api/admin/campaigns/ai/generate", { description: userMessage });
      const data = await res.json();
      if (data.campaign) {
        setDraft(data.campaign);
        setMessages((prev) => [...prev, { role: "assistant", content: `I've generated a "${data.campaign.name}" campaign draft. Review it below and save when ready.` }]);
      } else {
        setMessages((prev) => [...prev, { role: "assistant", content: data.message || "Could not generate a campaign from that description." }]);
      }
    } catch {
      toast({ title: "AI generation failed", variant: "destructive" });
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="border-purple-200 dark:border-purple-800 bg-gradient-to-r from-purple-50/50 via-blue-50/30 to-indigo-50/50 dark:from-purple-950/30 dark:via-blue-950/20 dark:to-indigo-950/30">
        <CardHeader className="pb-3">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-gradient-to-br from-purple-500 to-indigo-500 rounded-lg shadow-md">
              <Bot className="h-5 w-5 text-white" />
            </div>
            <div>
              <CardTitle className="text-base">AI Campaign Builder</CardTitle>
              <CardDescription className="text-xs">Describe your campaign idea and AI will generate a structured draft</CardDescription>
            </div>
            <Badge variant="secondary" className="ml-auto text-[10px] bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300 uppercase tracking-wider font-bold">Gemini</Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <ScrollArea className="h-[280px] rounded-lg border bg-background dark:bg-background p-3">
            {messages.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm gap-2">
                <Sparkles className="h-8 w-8 opacity-30" />
                <p>Describe a campaign you'd like to create...</p>
                <div className="flex flex-wrap gap-2 mt-2 justify-center">
                  {[
                    "Launch a summer data promotion with 50% more data",
                    "Send a maintenance notification for network upgrade this weekend",
                    "Create a win-back campaign for churned prepaid users",
                    "Notify all subscribers about updated privacy policy",
                  ].map((suggestion) => (
                    <Button key={suggestion} variant="outline" size="sm" className="text-xs h-auto py-1.5 px-3 max-w-[250px] text-left whitespace-normal" onClick={() => setInput(suggestion)}>
                      {suggestion}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((msg, i) => (
              <div key={i} className={`mb-3 flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${msg.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted"}`}>
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                </div>
              </div>
            ))}
            {isGenerating && (
              <div className="flex justify-start mb-3">
                <div className="bg-muted rounded-lg px-3 py-2 flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Generating campaign draft...
                </div>
              </div>
            )}
          </ScrollArea>
          <div className="flex gap-2">
            <Input placeholder="Describe your campaign idea..." value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleSend()} disabled={isGenerating} />
            <Button onClick={handleSend} disabled={!input.trim() || isGenerating} size="icon">
              {isGenerating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </Button>
          </div>
        </CardContent>
      </Card>
      {draft && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-purple-500" />
              Generated Campaign Draft
            </CardTitle>
            <CardDescription>Review and edit before saving</CardDescription>
          </CardHeader>
          <CardContent>
            <CampaignForm
              initialData={{
                name: draft.name || "", description: draft.description || "", type: draft.type || "marketing",
                channel: draft.channel || "sms", content: draft.content || "", targetAudience: draft.targetAudience || "",
                metadata: draft.metadata || {}, status: "draft",
              }}
              onSubmit={(data) => onSave(data)}
              submitLabel="Save as Draft"
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function SMSCharCounter({ text }: { text: string }) {
  const charCount = text.length;
  const segments = Math.ceil(charCount / 160) || 1;
  const remaining = segments * 160 - charCount;
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground mt-1">
      <span>{charCount} characters</span>
      <span>{segments} segment{segments > 1 ? "s" : ""}</span>
      <span>{remaining} remaining</span>
      {charCount > 160 && <Badge variant="outline" className="text-[10px] text-orange-600 border-orange-300">Multi-segment</Badge>}
    </div>
  );
}

function MessagePreview({ content, channel }: { content: string; channel: string }) {
  const preview = content.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (_, path) => {
    const samples: Record<string, string> = {
      "subscriber.name": "John Doe", "subscriber.email": "john@example.com", "campaign.name": "Summer Sale",
      "promo.code": "SAVE20", "promo.value": "20", "plan.name": "Premium Plan", "plan.price": "49.99", "plan.data": "50",
    };
    return samples[path] || `[${path}]`;
  });

  if (channel === "sms") {
    return (
      <div className="bg-gray-100 dark:bg-gray-800 rounded-2xl p-4 max-w-xs">
        <div className="flex items-center gap-2 mb-2 text-xs text-muted-foreground"><Phone className="h-3 w-3" /><span>SMS Preview</span></div>
        <div className="bg-blue-500 text-white rounded-2xl rounded-tl-sm p-3 text-sm">{preview || "Type your message..."}</div>
        <SMSCharCounter text={preview} />
      </div>
    );
  }
  if (channel === "rcs") {
    return (
      <div className="bg-gray-100 dark:bg-gray-800 rounded-2xl p-4 max-w-sm">
        <div className="flex items-center gap-2 mb-2 text-xs text-muted-foreground"><Smartphone className="h-3 w-3" /><span>RCS Preview</span></div>
        <div className="bg-white dark:bg-gray-700 border rounded-xl overflow-hidden shadow-sm">
          <div className="h-32 bg-gradient-to-br from-blue-400 to-purple-500 flex items-center justify-center"><Image className="h-8 w-8 text-white/60" /></div>
          <div className="p-3"><p className="text-sm font-medium mb-1">Campaign Message</p><p className="text-xs text-muted-foreground">{preview || "Your rich message content..."}</p></div>
          <div className="flex border-t">
            <button className="flex-1 py-2 text-xs text-blue-600 font-medium hover:bg-blue-50 dark:hover:bg-blue-900/20 border-r">Learn More</button>
            <button className="flex-1 py-2 text-xs text-blue-600 font-medium hover:bg-blue-50 dark:hover:bg-blue-900/20">Redeem</button>
          </div>
        </div>
      </div>
    );
  }
  if (channel === "webhook") {
    return (
      <div className="bg-gray-100 dark:bg-gray-800 rounded-xl p-4 max-w-md">
        <div className="flex items-center gap-2 mb-2 text-xs text-muted-foreground"><Webhook className="h-3 w-3" /><span>Webhook Payload Preview</span></div>
        <pre className="text-[11px] bg-gray-900 text-green-400 p-3 rounded-lg overflow-x-auto">
{JSON.stringify({ campaign: { name: "Campaign Name" }, subscriber: { name: "John Doe", email: "john@example.com" }, message: preview, timestamp: new Date().toISOString() }, null, 2)}
        </pre>
      </div>
    );
  }
  return (
    <div className="bg-gray-100 dark:bg-gray-800 rounded-xl p-4 max-w-sm">
      <div className="flex items-center gap-2 mb-2 text-xs text-muted-foreground"><Bell className="h-3 w-3" /><span>{channel === "content" ? "In-App Notification" : "Push Notification"} Preview</span></div>
      <div className="bg-white dark:bg-gray-700 border rounded-xl p-3 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="p-2 bg-blue-100 dark:bg-blue-900/30 rounded-lg shrink-0"><Megaphone className="h-4 w-4 text-blue-600" /></div>
          <div><p className="text-sm font-medium">Campaign Notification</p><p className="text-xs text-muted-foreground mt-0.5">{preview || "Notification content..."}</p><p className="text-[10px] text-muted-foreground mt-1">Just now</p></div>
        </div>
      </div>
    </div>
  );
}

function VariableInsertBar({ onInsert }: { onInsert: (variable: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1 mt-2">
      <span className="text-[10px] text-muted-foreground mr-1 self-center">Variables:</span>
      {TEMPLATE_VARIABLES.map((v) => (
        <Button key={v.key} variant="outline" size="sm" className="h-5 text-[10px] px-1.5" onClick={() => onInsert(v.key)} title={v.description}>
          {v.key.replace(/\{\{|\}\}/g, "")}
        </Button>
      ))}
    </div>
  );
}

function ChannelConfigPanel({ channel, config, onChange }: { channel: string; config: Record<string, unknown>; onChange: (config: Record<string, unknown>) => void }) {
  if (channel === "rcs") {
    return (
      <div className="space-y-3 p-4 border rounded-lg bg-muted/30">
        <div className="flex items-center gap-2 mb-2"><Zap className="h-4 w-4 text-purple-500" /><Label className="font-medium text-sm">RCS Rich Message Configuration</Label></div>
        <div className="space-y-2"><Label className="text-xs">Card Image URL</Label><Input value={(config.imageUrl as string) || ""} onChange={(e) => onChange({ ...config, imageUrl: e.target.value })} placeholder="https://example.com/image.jpg" /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2"><Label className="text-xs">Button 1 Label</Label><Input value={(config.button1Label as string) || ""} onChange={(e) => onChange({ ...config, button1Label: e.target.value })} placeholder="Learn More" /></div>
          <div className="space-y-2"><Label className="text-xs">Button 1 URL</Label><Input value={(config.button1Url as string) || ""} onChange={(e) => onChange({ ...config, button1Url: e.target.value })} placeholder="https://..." /></div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2"><Label className="text-xs">Button 2 Label</Label><Input value={(config.button2Label as string) || ""} onChange={(e) => onChange({ ...config, button2Label: e.target.value })} placeholder="Redeem" /></div>
          <div className="space-y-2"><Label className="text-xs">Button 2 URL</Label><Input value={(config.button2Url as string) || ""} onChange={(e) => onChange({ ...config, button2Url: e.target.value })} placeholder="https://..." /></div>
        </div>
        <div className="space-y-2"><Label className="text-xs">Card Title</Label><Input value={(config.cardTitle as string) || ""} onChange={(e) => onChange({ ...config, cardTitle: e.target.value })} placeholder="Special Offer" /></div>
        <div className="flex items-center gap-2"><Switch checked={!!config.enableCarousel} onCheckedChange={(v) => onChange({ ...config, enableCarousel: v })} /><Label className="text-xs">Enable Carousel (multiple cards)</Label></div>
        {config.enableCarousel ? (<div className="space-y-2"><Label className="text-xs">Number of Cards</Label><Input type="number" value={(config.carouselCount as number) || 2} onChange={(e) => onChange({ ...config, carouselCount: parseInt(e.target.value) || 2 })} min={2} max={10} /></div>) : null}
      </div>
    );
  }
  if (channel === "webhook") {
    return (
      <div className="space-y-3 p-4 border rounded-lg bg-muted/30">
        <div className="flex items-center gap-2 mb-2"><Webhook className="h-4 w-4 text-orange-500" /><Label className="font-medium text-sm">Webhook Output Configuration</Label></div>
        <div className="space-y-2"><Label className="text-xs">Target URL *</Label><div className="relative"><Globe className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" /><Input value={(config.webhookUrl as string) || ""} onChange={(e) => onChange({ ...config, webhookUrl: e.target.value })} placeholder="https://your-api.com/webhook" className="pl-9" /></div></div>
        <div className="space-y-2"><Label className="text-xs">Custom Headers (JSON)</Label><Textarea value={(config.webhookHeaders as string) || ""} onChange={(e) => onChange({ ...config, webhookHeaders: e.target.value })} placeholder='{"Authorization": "Bearer xxx"}' rows={2} className="font-mono text-xs" /></div>
        <div className="space-y-2"><Label className="text-xs">Payload Template</Label><Textarea value={(config.payloadTemplate as string) || ""} onChange={(e) => onChange({ ...config, payloadTemplate: e.target.value })} placeholder="Custom payload JSON template with {{variables}}..." rows={4} className="font-mono text-xs" /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2"><Label className="text-xs">Retry Policy</Label><Select value={(config.retryPolicy as string) || "3x"} onValueChange={(v) => onChange({ ...config, retryPolicy: v })}><SelectTrigger className="text-xs"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="none">No Retry</SelectItem><SelectItem value="1x">1 Retry</SelectItem><SelectItem value="3x">3 Retries</SelectItem><SelectItem value="5x">5 Retries</SelectItem></SelectContent></Select></div>
          <div className="space-y-2"><Label className="text-xs">Timeout (seconds)</Label><Input type="number" value={(config.timeout as number) || 10} onChange={(e) => onChange({ ...config, timeout: parseInt(e.target.value) || 10 })} min={1} max={60} /></div>
        </div>
      </div>
    );
  }
  if (channel === "content" || channel === "in_app") {
    return (
      <div className="space-y-3 p-4 border rounded-lg bg-muted/30">
        <div className="flex items-center gap-2 mb-2"><Bell className="h-4 w-4 text-blue-500" /><Label className="font-medium text-sm">In-App Content Configuration</Label></div>
        <div className="space-y-2"><Label className="text-xs">Notification Category</Label><Select value={(config.category as string) || "campaign"} onValueChange={(v) => onChange({ ...config, category: v })}><SelectTrigger className="text-xs"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="campaign">Campaign</SelectItem><SelectItem value="bill_reminder">Bill Reminder</SelectItem><SelectItem value="usage_alert">Usage Alert</SelectItem><SelectItem value="financial_tip">Financial Tip</SelectItem></SelectContent></Select></div>
        <div className="space-y-2"><Label className="text-xs">Icon</Label><Select value={(config.icon as string) || "Megaphone"} onValueChange={(v) => onChange({ ...config, icon: v })}><SelectTrigger className="text-xs"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="Megaphone">Megaphone</SelectItem><SelectItem value="CreditCard">Credit Card</SelectItem><SelectItem value="TrendingUp">Trending Up</SelectItem><SelectItem value="AlertTriangle">Alert</SelectItem><SelectItem value="Lightbulb">Lightbulb</SelectItem><SelectItem value="DollarSign">Dollar Sign</SelectItem><SelectItem value="Radio">Radio</SelectItem></SelectContent></Select></div>
        <div className="space-y-2"><Label className="text-xs">Redirect URL (optional)</Label><Input value={(config.redirectUrl as string) || ""} onChange={(e) => onChange({ ...config, redirectUrl: e.target.value })} placeholder="/plans or /account" /></div>
        <div className="flex items-center gap-2"><Switch checked={!!config.respectQuietHours} onCheckedChange={(v) => onChange({ ...config, respectQuietHours: v })} /><Label className="text-xs">Respect quiet hours</Label></div>
      </div>
    );
  }
  return null;
}

function CampaignForm({ initialData, onSubmit, submitLabel = "Save Campaign", isSubmitting = false }: { initialData: CampaignFormData; onSubmit: (data: CampaignFormData) => void; submitLabel?: string; isSubmitting?: boolean }) {
  const [form, setForm] = useState<CampaignFormData>(initialData);
  const [showPreview, setShowPreview] = useState(false);
  const updateField = (field: keyof CampaignFormData, value: any) => { setForm((prev) => ({ ...prev, [field]: value })); };
  const insertVariable = (variable: string) => { updateField("content", (form.content || "") + variable); };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2"><Label>Campaign Name</Label><Input value={form.name} onChange={(e) => updateField("name", e.target.value)} placeholder="Enter campaign name" /></div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><Label>Type</Label><Select value={form.type} onValueChange={(v) => updateField("type", v)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="marketing">Marketing</SelectItem><SelectItem value="informational">Informational</SelectItem><SelectItem value="regulatory_compliance">Regulatory & Compliance</SelectItem><SelectItem value="operations">Operations</SelectItem></SelectContent></Select></div>
          <div className="space-y-2"><Label>Channel</Label><Select value={form.channel || "sms"} onValueChange={(v) => updateField("channel", v)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="sms">SMS</SelectItem><SelectItem value="rcs">RCS</SelectItem><SelectItem value="email">Email</SelectItem><SelectItem value="push">Push Notification</SelectItem><SelectItem value="in_app">In-App</SelectItem><SelectItem value="webhook">Webhook</SelectItem><SelectItem value="content">Content (Notification Center)</SelectItem></SelectContent></Select></div>
        </div>
      </div>
      <div className="space-y-2"><Label>Description</Label><Textarea value={form.description || ""} onChange={(e) => updateField("description", e.target.value)} placeholder="Brief description of the campaign" rows={2} /></div>
      <div className="space-y-2">
        <div className="flex items-center justify-between"><Label>Content / Message</Label><Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setShowPreview(!showPreview)}><Eye className="h-3 w-3 mr-1" />{showPreview ? "Hide Preview" : "Preview"}</Button></div>
        <Textarea value={form.content || ""} onChange={(e) => updateField("content", e.target.value)} placeholder="Use {{subscriber.name}}, {{promo.code}}, {{plan.name}} etc. for variable substitution..." rows={4} />
        {form.channel === "sms" && <SMSCharCounter text={form.content || ""} />}
        <VariableInsertBar onInsert={insertVariable} />
      </div>
      {showPreview && (<div className="flex justify-center py-2"><MessagePreview content={form.content || ""} channel={form.channel || "sms"} /></div>)}
      <ChannelConfigPanel channel={form.channel || "sms"} config={(form.channelConfig || {}) as Record<string, unknown>} onChange={(config) => updateField("channelConfig", config)} />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2"><Label>Target Audience</Label><Input value={form.targetAudience || ""} onChange={(e) => updateField("targetAudience", e.target.value)} placeholder="e.g. All active subscribers" /></div>
        <div className="space-y-2"><Label>Status</Label><Select value={form.status || "draft"} onValueChange={(v) => updateField("status", v)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="draft">Draft</SelectItem><SelectItem value="scheduled">Scheduled</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="paused">Paused</SelectItem><SelectItem value="completed">Completed</SelectItem><SelectItem value="archived">Archived</SelectItem></SelectContent></Select></div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2"><Label>Valid From</Label><Input type="datetime-local" value={form.validFrom ? new Date(form.validFrom).toISOString().slice(0, 16) : ""} onChange={(e) => updateField("validFrom", e.target.value ? new Date(e.target.value).toISOString() : null)} /></div>
        <div className="space-y-2"><Label>Valid To</Label><Input type="datetime-local" value={form.validTo ? new Date(form.validTo).toISOString().slice(0, 16) : ""} onChange={(e) => updateField("validTo", e.target.value ? new Date(e.target.value).toISOString() : null)} /></div>
      </div>
      <div className="flex justify-end gap-2">
        <Button onClick={() => onSubmit(form)} disabled={!form.name?.trim() || isSubmitting}>
          {isSubmitting ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}

function CampaignAnalyticsDashboard({ campaign }: { campaign: Campaign }) {
  const { data: analytics, isLoading } = useQuery<any>({
    queryKey: ["/api/admin/campaigns", campaign.id, "analytics"],
    queryFn: async () => { const res = await apiRequest("GET", `/api/admin/campaigns/${campaign.id}/analytics`); return res.json(); },
  });
  const { data: deliveriesData } = useQuery<any>({
    queryKey: ["/api/admin/campaigns", campaign.id, "deliveries"],
    queryFn: async () => { const res = await apiRequest("GET", `/api/admin/campaigns/${campaign.id}/deliveries?limit=20`); return res.json(); },
  });

  if (isLoading) {
    return (<div className="space-y-4">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div>);
  }

  const stats = analytics?.stats || {};
  const timeline = analytics?.timeline || [];
  const channelBreakdown = analytics?.channelBreakdown || [];
  const deliveries = deliveriesData?.deliveries || [];
  const deliveryRate = stats.total ? ((stats.delivered / stats.total) * 100).toFixed(1) : "0";
  const openRate = stats.delivered ? ((stats.opened / stats.delivered) * 100).toFixed(1) : "0";
  const clickRate = stats.opened ? ((stats.clicked / stats.opened) * 100).toFixed(1) : "0";

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card><CardContent className="p-4"><div className="flex items-center gap-2 mb-1"><Users className="h-4 w-4 text-blue-500" /><span className="text-xs text-muted-foreground">Total Reach</span></div><p className="text-2xl font-bold">{stats.total || (campaign as any).totalRecipients || 0}</p><p className="text-xs text-muted-foreground">{deliveryRate}% delivery rate</p></CardContent></Card>
        <Card><CardContent className="p-4"><div className="flex items-center gap-2 mb-1"><CheckCircle className="h-4 w-4 text-green-500" /><span className="text-xs text-muted-foreground">Delivered</span></div><p className="text-2xl font-bold text-green-600">{stats.delivered || (campaign as any).deliveredCount || 0}</p><p className="text-xs text-red-500">{stats.failed || (campaign as any).failedCount || 0} failed</p></CardContent></Card>
        <Card><CardContent className="p-4"><div className="flex items-center gap-2 mb-1"><Eye className="h-4 w-4 text-purple-500" /><span className="text-xs text-muted-foreground">Opened</span></div><p className="text-2xl font-bold text-purple-600">{stats.opened || (campaign as any).openedCount || 0}</p><p className="text-xs text-muted-foreground">{openRate}% open rate</p></CardContent></Card>
        <Card><CardContent className="p-4"><div className="flex items-center gap-2 mb-1"><MousePointer className="h-4 w-4 text-orange-500" /><span className="text-xs text-muted-foreground">Clicked</span></div><p className="text-2xl font-bold text-orange-600">{stats.clicked || (campaign as any).clickedCount || 0}</p><p className="text-xs text-muted-foreground">{clickRate}% click rate</p></CardContent></Card>
      </div>
      {channelBreakdown.length > 0 && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm">Per-Channel Breakdown</CardTitle></CardHeader><CardContent>
          <Table><TableHeader><TableRow><TableHead className="text-xs">Channel</TableHead><TableHead className="text-xs">Total</TableHead><TableHead className="text-xs">Delivered</TableHead><TableHead className="text-xs">Failed</TableHead><TableHead className="text-xs">Opened</TableHead></TableRow></TableHeader>
            <TableBody>{channelBreakdown.map((ch: any) => (<TableRow key={ch.channel}><TableCell className="text-xs font-medium">{(ch.channel || "").toUpperCase()}</TableCell><TableCell className="text-xs">{ch.total}</TableCell><TableCell className="text-xs text-green-600">{ch.delivered}</TableCell><TableCell className="text-xs text-red-500">{ch.failed}</TableCell><TableCell className="text-xs">{ch.opened}</TableCell></TableRow>))}</TableBody>
          </Table></CardContent></Card>
      )}
      {timeline.length > 0 && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Activity className="h-4 w-4" />Delivery Timeline</CardTitle></CardHeader><CardContent>
          <div className="space-y-2">{timeline.map((entry: any, i: number) => (
            <div key={i} className="flex items-center gap-3 text-xs"><span className="text-muted-foreground w-32 shrink-0">{new Date(entry.date).toLocaleString()}</span><div className="flex items-center gap-2 flex-1"><div className="flex-1 bg-gray-100 dark:bg-gray-800 rounded-full h-4 overflow-hidden flex">{entry.delivered > 0 && <div className="bg-green-500 h-full" style={{ width: `${(entry.delivered / Math.max(entry.sent, 1)) * 100}%` }} />}{entry.failed > 0 && <div className="bg-red-500 h-full" style={{ width: `${(entry.failed / Math.max(entry.sent, 1)) * 100}%` }} />}</div><span className="text-muted-foreground w-16 text-right">{entry.sent} sent</span></div></div>
          ))}</div></CardContent></Card>
      )}
      <Card><CardHeader className="pb-2"><CardTitle className="text-sm">Delivery Log</CardTitle><CardDescription className="text-xs">Per-recipient delivery status</CardDescription></CardHeader><CardContent>
        {deliveries.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground text-sm"><Send className="h-8 w-8 mx-auto mb-2 opacity-20" /><p>No deliveries yet. Send the campaign to see delivery logs.</p></div>
        ) : (
          <div className="max-h-[300px] overflow-auto">
            <Table><TableHeader><TableRow><TableHead className="text-xs">Subscriber</TableHead><TableHead className="text-xs">Channel</TableHead><TableHead className="text-xs">Status</TableHead><TableHead className="text-xs">Sent At</TableHead><TableHead className="text-xs">Error</TableHead></TableRow></TableHeader>
              <TableBody>{deliveries.map((d: any) => (<TableRow key={d.id}><TableCell className="text-xs">{d.subscriberId?.slice(0, 8) || "N/A"}...</TableCell><TableCell className="text-xs">{(d.channel || "").toUpperCase()}</TableCell><TableCell><Badge className={`text-[10px] ${d.status === "delivered" ? "bg-green-100 text-green-700" : d.status === "failed" ? "bg-red-100 text-red-700" : d.status === "sent" ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-700"}`}>{d.status}</Badge></TableCell><TableCell className="text-xs">{d.sentAt ? new Date(d.sentAt).toLocaleString() : "-"}</TableCell><TableCell className="text-xs text-red-500 max-w-[150px] truncate">{d.errorMessage || "-"}</TableCell></TableRow>))}</TableBody>
            </Table>
          </div>
        )}
      </CardContent></Card>
    </div>
  );
}

function CampaignCalendar({ campaigns: campaignList }: { campaigns: Campaign[] }) {
  const today = new Date();
  const [currentMonth, setCurrentMonth] = useState(today.getMonth());
  const [currentYear, setCurrentYear] = useState(today.getFullYear());

  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const firstDayOfWeek = new Date(currentYear, currentMonth, 1).getDay();

  const calendarDays = useMemo(() => {
    const days: { day: number | null; campaigns: Campaign[] }[] = [];
    for (let i = 0; i < firstDayOfWeek; i++) {
      days.push({ day: null, campaigns: [] });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const dayDate = new Date(currentYear, currentMonth, day);
      const dayCampaigns = campaignList.filter((c) => {
        const schedAt = c.scheduledAt ? new Date(c.scheduledAt) : null;
        const start = c.startDate ? new Date(c.startDate) : null;
        const end = c.endDate ? new Date(c.endDate) : null;

        if (schedAt && schedAt.toDateString() === dayDate.toDateString()) return true;
        if (start && end && dayDate >= start && dayDate <= end) return true;
        if (start && !end && dayDate >= start && c.status === "active") return true;
        return false;
      });
      days.push({ day, campaigns: dayCampaigns });
    }
    return days;
  }, [campaignList, currentMonth, currentYear, daysInMonth, firstDayOfWeek]);

  const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-lg flex items-center gap-2">
            <Calendar className="h-5 w-5 text-blue-500" />
            Campaign Calendar
          </CardTitle>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (currentMonth === 0) { setCurrentMonth(11); setCurrentYear((y) => y - 1); }
                else setCurrentMonth((m) => m - 1);
              }}
            >
              &lt;
            </Button>
            <span className="font-medium min-w-[140px] text-center">
              {monthNames[currentMonth]} {currentYear}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (currentMonth === 11) { setCurrentMonth(0); setCurrentYear((y) => y + 1); }
                else setCurrentMonth((m) => m + 1);
              }}
            >
              &gt;
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-7 gap-px bg-border rounded-lg overflow-hidden">
          {dayNames.map((dn) => (
            <div key={dn} className="bg-muted p-2 text-center text-xs font-medium text-muted-foreground">
              {dn}
            </div>
          ))}
          {calendarDays.map((cell, idx) => {
            const isToday = cell.day !== null &&
              today.getDate() === cell.day &&
              today.getMonth() === currentMonth &&
              today.getFullYear() === currentYear;
            return (
              <div
                key={idx}
                className={`bg-background p-1 min-h-[80px] ${cell.day === null ? "bg-muted/50" : ""} ${isToday ? "ring-2 ring-blue-500 ring-inset" : ""}`}
              >
                {cell.day !== null && (
                  <>
                    <div className={`text-xs font-medium mb-1 ${isToday ? "text-blue-600 dark:text-blue-400" : ""}`}>
                      {cell.day}
                    </div>
                    <div className="space-y-0.5">
                      {cell.campaigns.slice(0, 3).map((c) => (
                        <div
                          key={c.id}
                          className={`text-[10px] px-1 py-0.5 rounded truncate ${
                            c.status === "active" ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300" :
                            c.status === "scheduled" ? "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-300" :
                            c.status === "paused" ? "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-300" :
                            "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300"
                          }`}
                          title={c.name}
                        >
                          {c.name}
                        </div>
                      ))}
                      {cell.campaigns.length > 3 && (
                        <div className="text-[10px] text-muted-foreground px-1">
                          +{cell.campaigns.length - 3} more
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

function AuditLogDisplay({ logs }: { logs: CampaignAuditLogEntry[] }) {
  if (!logs || logs.length === 0) {
    return (
      <div className="text-center py-8 text-muted-foreground">
        <History className="h-8 w-8 mx-auto mb-2 opacity-50" />
        <p>No audit entries yet</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {logs.map((log) => (
        <div key={log.id} className="flex items-start gap-3 p-3 rounded-lg border bg-muted/30">
          <div className="mt-0.5">
            {log.action === "status_change" ? (
              <div className="w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-900 flex items-center justify-center">
                <RefreshCw className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              </div>
            ) : log.action === "audience_updated" ? (
              <div className="w-8 h-8 rounded-full bg-indigo-100 dark:bg-indigo-900 flex items-center justify-center">
                <Target className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              </div>
            ) : (
              <div className="w-8 h-8 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center">
                <History className="h-4 w-4 text-gray-600 dark:text-gray-400" />
              </div>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium">{log.details}</span>
              {log.fromStatus && log.toStatus && (
                <span className="flex items-center gap-1">
                  <StatusBadge status={log.fromStatus} />
                  <ChevronRight className="h-3 w-3" />
                  <StatusBadge status={log.toStatus} />
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
              {log.userName && <span>{log.userName}</span>}
              <span>{log.createdAt ? new Date(log.createdAt).toLocaleString() : ""}</span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function CampaignDetail({ campaignId, onBack }: { campaignId: string; onBack: () => void }) {
  const { toast } = useToast();
  const [deleteConfirm, setDeleteConfirm] = useState(false);

  const { data, isLoading, refetch } = useQuery<{
    campaign: Campaign;
    audiences: CampaignAudience[];
    auditLogs: CampaignAuditLogEntry[];
  }>({
    queryKey: ["/api/campaigns", campaignId],
    queryFn: async () => {
      const res = await fetch(`/api/campaigns/${campaignId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch campaign");
      return res.json();
    },
  });

  const [pendingTransition, setPendingTransition] = useState<string | null>(null);

  const transitionMutation = useMutation({
    mutationFn: ({ status, decision }: { status: string; decision: DecisionRationale }) =>
      apiRequest("POST", `/api/campaigns/${campaignId}/transition`, { status, decision }),
    onSuccess: () => {
      refetch();
      queryClient.invalidateQueries({ queryKey: ["/api/campaigns"] });
      setPendingTransition(null);
      toast({ title: "Status updated" });
    },
    onError: (err: Error) => {
      toast({ title: "Transition failed", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (decision: DecisionRationale) =>
      apiRequest("DELETE", `/api/campaigns/${campaignId}`, { decision }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/campaigns"] });
      toast({ title: "Campaign deleted" });
      onBack();
    },
    onError: (err: Error) => {
      toast({ title: "Failed to delete", description: err.message, variant: "destructive" });
    },
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!data) return null;

  const { campaign, audiences, auditLogs } = data;
  const currentAudience = audiences?.[0];
  const allowedTransitions = TRANSITIONS[campaign.status] || [];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4 mr-1" /> Back
        </Button>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between">
            <div>
              <CardTitle className="text-xl flex items-center gap-3">
                <Megaphone className="h-5 w-5 text-indigo-500" />
                {campaign.name}
                <StatusBadge status={campaign.status} />
              </CardTitle>
              <CardDescription className="mt-1">
                {campaign.description || "No description"}
                <span className="ml-3 text-xs">ID: <code className="bg-muted px-1 py-0.5 rounded">{campaign.id.slice(0, 8)}...</code></span>
              </CardDescription>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {allowedTransitions.map((targetStatus) => {
                const t = TRANSITION_LABELS[targetStatus];
                if (!t) return null;
                const Icon = t.icon;
                return (
                  <Button
                    key={targetStatus}
                    variant={t.variant as any}
                    size="sm"
                    onClick={() => setPendingTransition(targetStatus)}
                    disabled={transitionMutation.isPending}
                  >
                    <Icon className="h-4 w-4 mr-1" />
                    {t.label}
                  </Button>
                );
              })}
              <Button variant="destructive" size="sm" onClick={() => setDeleteConfirm(true)}>
                <Trash2 className="h-4 w-4 mr-1" /> Delete
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <div>
              <span className="text-muted-foreground">Type</span>
              <div className="font-medium capitalize">{campaign.type?.replace(/_/g, " ")}</div>
            </div>
            <div>
              <span className="text-muted-foreground">Schedule</span>
              <div className="font-medium capitalize">{campaign.scheduleType?.replace(/_/g, " ") || "Not set"}</div>
            </div>
            <div>
              <span className="text-muted-foreground">Scheduled At</span>
              <div className="font-medium">
                {campaign.scheduledAt ? new Date(campaign.scheduledAt).toLocaleString() : "Not set"}
              </div>
            </div>
            <div>
              <span className="text-muted-foreground">Created</span>
              <div className="font-medium">
                {campaign.createdAt ? new Date(campaign.createdAt).toLocaleDateString() : ""}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="audience" className="space-y-4">
        <TabsList>
          <TabsTrigger value="audience" className="gap-1"><Target className="h-4 w-4" /> Audience</TabsTrigger>
          <TabsTrigger value="schedule" className="gap-1"><Calendar className="h-4 w-4" /> Schedule</TabsTrigger>
          <TabsTrigger value="audit" className="gap-1"><History className="h-4 w-4" /> Audit Log</TabsTrigger>
        </TabsList>

        <TabsContent value="audience">
          <AudienceSelector campaignId={campaign.id} currentAudience={currentAudience} onSave={() => refetch()} />
        </TabsContent>

        <TabsContent value="schedule">
          <SchedulingControls campaign={campaign} onSave={() => refetch()} />
        </TabsContent>

        <TabsContent value="audit">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <History className="h-5 w-5 text-orange-500" />
                Campaign History
              </CardTitle>
              <CardDescription>All state changes and modifications</CardDescription>
            </CardHeader>
            <CardContent>
              <AuditLogDisplay logs={auditLogs} />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <DecisionRationaleDialog
        open={deleteConfirm}
        onOpenChange={setDeleteConfirm}
        title="Delete campaign"
        description={`Permanently delete "${campaign.name}". Add a one-sentence reason for the decision log.`}
        actionLabel="Delete campaign"
        destructive
        isPending={deleteMutation.isPending}
        onConfirm={(decision) => deleteMutation.mutate(decision)}
      />

      <DecisionRationaleDialog
        open={!!pendingTransition}
        onOpenChange={(o) => !o && setPendingTransition(null)}
        title="Change campaign status"
        description={pendingTransition ? `Move "${campaign.name}" to "${pendingTransition}". Add a one-sentence reason for the decision log.` : ""}
        actionLabel="Update status"
        isPending={transitionMutation.isPending}
        onConfirm={(decision) => pendingTransition && transitionMutation.mutate({ status: pendingTransition, decision })}
      />
    </div>
  );
}

export default function AdminCampaigns() {
  const { toast } = useToast();
  const [searchQuery, setSearchQuery] = useState("");
  const [promotionToDelete, setPromotionToDelete] = useState<{ id: string; name: string } | null>(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [analyticsCampaign, setAnalyticsCampaign] = useState<Campaign | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newType, setNewType] = useState("push_notification");
  const [activeTab, setActiveTab] = useState("list");

  const [showPromotionDialog, setShowPromotionDialog] = useState(false);
  const [editingPromotion, setEditingPromotion] = useState<Promotion | null>(null);
  const [promotionForm, setPromotionForm] = useState({
    name: "", description: "", type: "percentage_discount", value: "",
    campaignId: "", status: "active", validFrom: "", validTo: "",
    usageType: "single_use", maxRedemptionsPerUser: "1",
    conditions: { minSpend: "", eligiblePlans: "", firstTimeOnly: false },
    eligibility: { userIds: "", roles: "", groups: "", plans: "" },
  });
  const [showCodeGenDialog, setShowCodeGenDialog] = useState(false);
  const [codeGenForm, setCodeGenForm] = useState({
    promotionId: "", codeType: "serial", code: "", maxRedemptions: 100,
    count: 10, length: 8, prefix: "", characterSet: "alphanumeric", expiresAt: "",
  });
  const [showValidateDialog, setShowValidateDialog] = useState(false);
  const [validateCode, setValidateCode] = useState("");
  const [validationResult, setValidationResult] = useState<any>(null);

  const { data: campaignList, isLoading } = useQuery<Campaign[]>({
    queryKey: ["/api/campaigns"],
    queryFn: async () => {
      const res = await fetch("/api/campaigns", { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
  });

  const { data: calendarEvents } = useQuery<Campaign[]>({
    queryKey: ["/api/campaigns/calendar/events"],
    queryFn: async () => {
      const res = await fetch("/api/campaigns/calendar/events", { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
  });

  const { data: promotions = [] } = useQuery<Promotion[]>({
    queryKey: ["/api/promotions"],
    queryFn: async () => {
      const res = await fetch("/api/promotions", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const { data: promoCodes = [] } = useQuery<PromoCode[]>({
    queryKey: ["/api/promo-codes"],
    queryFn: async () => {
      const res = await fetch("/api/promo-codes", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const campaignsList = campaignList || [];

  const createPromotionMutation = useMutation({
    mutationFn: async (data: any) => {
      const res = await apiRequest("POST", "/api/promotions", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/promotions"] });
      setShowPromotionDialog(false);
      toast({ title: "Promotion saved" });
    },
    onError: () => toast({ title: "Failed to save promotion", variant: "destructive" }),
  });

  const generateCodesMutation = useMutation({
    mutationFn: async (data: any) => {
      const res = await apiRequest("POST", "/api/promo-codes/generate", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/promo-codes"] });
      setShowCodeGenDialog(false);
      toast({ title: "Promo codes generated" });
    },
    onError: () => toast({ title: "Failed to generate codes", variant: "destructive" }),
  });

  const validateCodeMutation = useMutation({
    mutationFn: async (code: string) => {
      const res = await apiRequest("POST", "/api/promo-codes/validate", { code });
      return res.json();
    },
    onSuccess: (data) => setValidationResult(data),
    onError: () => toast({ title: "Validation failed", variant: "destructive" }),
  });

  const handleSavePromotion = () => {
    const payload: any = {
      name: promotionForm.name,
      description: promotionForm.description,
      type: promotionForm.type,
      value: promotionForm.value,
      status: promotionForm.status,
      usageType: promotionForm.usageType,
      maxRedemptionsPerUser: promotionForm.usageType === "multi_use" ? parseInt(promotionForm.maxRedemptionsPerUser) || 1 : undefined,
      conditions: {
        minSpend: promotionForm.conditions.minSpend ? parseFloat(promotionForm.conditions.minSpend) : undefined,
        eligiblePlans: promotionForm.conditions.eligiblePlans ? promotionForm.conditions.eligiblePlans.split(",").map((s: string) => s.trim()).filter(Boolean) : undefined,
        firstTimeOnly: promotionForm.conditions.firstTimeOnly,
      },
      eligibility: {
        userIds: promotionForm.eligibility.userIds ? promotionForm.eligibility.userIds.split(",").map((s: string) => s.trim()).filter(Boolean) : undefined,
        roles: promotionForm.eligibility.roles ? promotionForm.eligibility.roles.split(",").map((s: string) => s.trim()).filter(Boolean) : undefined,
        groups: promotionForm.eligibility.groups ? promotionForm.eligibility.groups.split(",").map((s: string) => s.trim()).filter(Boolean) : undefined,
        plans: promotionForm.eligibility.plans ? promotionForm.eligibility.plans.split(",").map((s: string) => s.trim()).filter(Boolean) : undefined,
      },
    };
    if (promotionForm.campaignId) payload.campaignId = promotionForm.campaignId;
    if (promotionForm.validFrom) payload.validFrom = promotionForm.validFrom;
    if (promotionForm.validTo) payload.validTo = promotionForm.validTo;
    createPromotionMutation.mutate(payload);
  };

  const resetPromotionForm = () => {
    setPromotionForm({
      name: "", description: "", type: "percentage_discount", value: "",
      campaignId: "", status: "active", validFrom: "", validTo: "",
      usageType: "single_use", maxRedemptionsPerUser: "1",
      conditions: { minSpend: "", eligiblePlans: "", firstTimeOnly: false },
      eligibility: { userIds: "", roles: "", groups: "", plans: "" },
    });
    setEditingPromotion(null);
  };

  const deletePromotionMutation = useMutation({
    mutationFn: async ({ id, decision }: { id: string; decision: DecisionRationale }) => {
      await apiRequest("DELETE", `/api/promotions/${id}`, { decision });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/promotions"] });
      setPromotionToDelete(null);
      toast({ title: "Promotion deleted" });
    },
    onError: () => toast({ title: "Failed to delete promotion", variant: "destructive" }),
  });

  const deleteCodeMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/promo-codes/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/promo-codes"] });
      toast({ title: "Promo code deleted" });
    },
    onError: () => toast({ title: "Failed to delete code", variant: "destructive" }),
  });

  const handleGenerateCodes = () => {
    const payload: any = {
      promotionId: codeGenForm.promotionId,
      codeType: codeGenForm.codeType,
    };
    if (codeGenForm.codeType === "serial") {
      if (codeGenForm.code) payload.code = codeGenForm.code;
      payload.maxRedemptions = codeGenForm.maxRedemptions;
    } else {
      payload.count = codeGenForm.count;
      payload.length = codeGenForm.length;
      if (codeGenForm.prefix) payload.prefix = codeGenForm.prefix;
      payload.characterSet = codeGenForm.characterSet;
    }
    if (codeGenForm.expiresAt) payload.expiresAt = codeGenForm.expiresAt;
    generateCodesMutation.mutate(payload);
  };

  const createMutation = useMutation({
    mutationFn: () =>
      apiRequest("POST", "/api/campaigns", {
        name: newName,
        description: newDescription,
        type: newType,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/campaigns"] });
      setIsCreateOpen(false);
      setNewName("");
      setNewDescription("");
      setNewType("push_notification");
      toast({ title: "Campaign created" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to create campaign", description: err.message, variant: "destructive" });
    },
  });

  const sendMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/admin/campaigns/${id}/send`);
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/campaigns"] });
      toast({ title: "Campaign sent!", description: `Delivered to ${data.totalRecipients} recipients.` });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to send campaign", variant: "destructive" });
    },
  });

  const filteredCampaigns = useMemo(() => {
    return (campaignList || []).filter((c) => {
      const matchesSearch =
        c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.description || "").toLowerCase().includes(searchQuery.toLowerCase());
      const matchesStatus = statusFilter === "all" || c.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [campaignList, searchQuery, statusFilter]);

  const stats = useMemo(() => {
    const list = campaignList || [];
    return {
      total: list.length,
      draft: list.filter((c) => c.status === "draft").length,
      active: list.filter((c) => c.status === "active").length,
      scheduled: list.filter((c) => c.status === "scheduled").length,
      completed: list.filter((c) => c.status === "completed").length,
    };
  }, [campaignList]);

  if (selectedCampaignId) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-900 dark:to-gray-950 p-4 md:p-8">
        <div className="max-w-6xl mx-auto">
          <CampaignDetail campaignId={selectedCampaignId} onBack={() => setSelectedCampaignId(null)} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-900 dark:to-gray-950 p-4 md:p-8">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex items-center gap-3">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4 mr-1" /> Admin
            </Button>
          </Link>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <Card className="bg-gradient-to-br from-indigo-500 to-purple-600 text-white">
            <CardContent className="p-4 text-center">
              <div className="text-2xl font-bold">{stats.total}</div>
              <div className="text-xs opacity-80">Total</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 text-center">
              <div className="text-2xl font-bold text-gray-600">{stats.draft}</div>
              <div className="text-xs text-muted-foreground">Drafts</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 text-center">
              <div className="text-2xl font-bold text-blue-600">{stats.scheduled}</div>
              <div className="text-xs text-muted-foreground">Scheduled</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 text-center">
              <div className="text-2xl font-bold text-green-600">{stats.active}</div>
              <div className="text-xs text-muted-foreground">Active</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 text-center">
              <div className="text-2xl font-bold text-purple-600">{stats.completed}</div>
              <div className="text-xs text-muted-foreground">Completed</div>
            </CardContent>
          </Card>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <TabsList>
              <TabsTrigger value="list" className="gap-1"><Megaphone className="h-4 w-4" /> Campaigns</TabsTrigger>
              <TabsTrigger value="calendar" className="gap-1"><Calendar className="h-4 w-4" /> Calendar</TabsTrigger>
              <TabsTrigger value="promotions" className="gap-1"><Tag className="h-4 w-4" /> Promotions</TabsTrigger>
              <TabsTrigger value="codes" className="gap-1"><Copy className="h-4 w-4" /> Promo Codes</TabsTrigger>
            </TabsList>
            <div className="flex gap-2">
              {activeTab === "list" && (
                <Button onClick={() => setIsCreateOpen(true)} size="sm">
                  <Plus className="h-4 w-4 mr-1" /> New Campaign
                </Button>
              )}
              {activeTab === "promotions" && (
                <Button onClick={() => { resetPromotionForm(); setShowPromotionDialog(true); }} size="sm">
                  <Plus className="h-4 w-4 mr-1" /> New Promotion
                </Button>
              )}
              {activeTab === "codes" && (
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowValidateDialog(true)}>
                    <Search className="h-4 w-4 mr-1" /> Validate Code
                  </Button>
                  <Button onClick={() => setShowCodeGenDialog(true)} size="sm" disabled={promotions.length === 0}>
                    <Plus className="h-4 w-4 mr-1" /> Generate Codes
                  </Button>
                </div>
              )}
            </div>
          </div>

          <TabsContent value="list">
            <Card>
              <CardHeader>
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-lg">
                      <Megaphone className="h-5 w-5 text-white" />
                    </div>
                    <div>
                      <CardTitle className="text-xl">Campaign Management</CardTitle>
                      <CardDescription>
                        Create, schedule, and manage campaigns with audience targeting
                      </CardDescription>
                    </div>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Search campaigns..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="pl-10"
                    />
                  </div>
                  <Select value={statusFilter} onValueChange={setStatusFilter}>
                    <SelectTrigger className="w-[150px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Statuses</SelectItem>
                      <SelectItem value="draft">Draft</SelectItem>
                      <SelectItem value="scheduled">Scheduled</SelectItem>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="paused">Paused</SelectItem>
                      <SelectItem value="completed">Completed</SelectItem>
                      <SelectItem value="archived">Archived</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {isLoading ? (
                  <div className="flex justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin" />
                  </div>
                ) : filteredCampaigns.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Schedule</TableHead>
                        <TableHead>Created</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredCampaigns.map((campaign) => (
                        <TableRow
                          key={campaign.id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => setSelectedCampaignId(campaign.id)}
                        >
                          <TableCell>
                            <div>
                              <div className="font-medium">{campaign.name}</div>
                              {campaign.description && (
                                <div className="text-xs text-muted-foreground truncate max-w-[200px]">
                                  {campaign.description}
                                </div>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="capitalize">
                              {campaign.type?.replace(/_/g, " ")}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <StatusBadge status={campaign.status} />
                          </TableCell>
                          <TableCell className="text-sm">
                            {campaign.scheduledAt
                              ? new Date(campaign.scheduledAt).toLocaleDateString()
                              : campaign.scheduleType === "recurring"
                              ? `Recurring (${campaign.recurrence})`
                              : "Not scheduled"}
                          </TableCell>
                          <TableCell className="text-muted-foreground text-sm">
                            {campaign.createdAt ? new Date(campaign.createdAt).toLocaleDateString() : ""}
                          </TableCell>
                          <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center gap-1 justify-end">
                              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setAnalyticsCampaign(campaign)} title="Analytics">
                                <BarChart3 className="h-3.5 w-3.5" />
                              </Button>
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-blue-600" onClick={() => sendMutation.mutate(campaign.id)} disabled={sendMutation.isPending} title="Send">
                                <Send className="h-3.5 w-3.5" />
                              </Button>
                              <ChevronRight className="h-4 w-4 text-muted-foreground" />
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="text-center py-12 text-muted-foreground">
                    <Megaphone className="h-12 w-12 mx-auto mb-3 opacity-50" />
                    <p className="text-lg font-medium">No campaigns found</p>
                    <p className="text-sm">Create a campaign to get started</p>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="calendar">
            <CampaignCalendar campaigns={calendarEvents || []} />
          </TabsContent>

          <TabsContent value="promotions">
            <Card>
              <CardHeader>
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-gradient-to-br from-pink-500 to-orange-500 rounded-lg">
                    <Tag className="h-5 w-5 text-white" />
                  </div>
                  <div>
                    <CardTitle className="text-xl">Promotion Management</CardTitle>
                    <CardDescription>Create and manage promotional offers — discounts, data bonuses, free trials, feature unlocks, and more</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {promotions.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">
                    <Tag className="h-12 w-12 mx-auto mb-3 opacity-50" />
                    <p className="text-lg font-medium">No promotions yet</p>
                    <p className="text-sm mb-4">Create your first promotion to offer discounts, data bonuses, or unlock features</p>
                    <Button onClick={() => { resetPromotionForm(); setShowPromotionDialog(true); }} size="sm">
                      <Plus className="h-4 w-4 mr-1" /> Create Promotion
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {promotions.map((promo) => {
                      const typeInfo = PROMOTION_TYPES.find(t => t.value === promo.type);
                      const conditions = (promo.conditions || {}) as any;
                      const eligibility = (promo as any).eligibility || {};
                      const usageType = (promo as any).usageType || "single_use";
                      const linkedCodes = promoCodes.filter(c => c.promotionId === promo.id);
                      const activeCodes = linkedCodes.filter(c => c.status === "active");
                      const totalRedemptions = linkedCodes.reduce((s, c) => s + (c.currentRedemptions || 0), 0);
                      return (
                        <Card key={promo.id} className="border hover:shadow-sm transition-shadow">
                          <CardContent className="p-4">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap mb-1">
                                  <span className="text-lg">{typeInfo?.icon || "🏷"}</span>
                                  <span className="font-semibold">{promo.name}</span>
                                  <Badge className={`text-[10px] ${promo.status === "active" ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300" : promo.status === "expired" ? "bg-red-100 text-red-800" : "bg-gray-100 text-gray-800"}`}>{promo.status}</Badge>
                                  <Badge variant="outline" className="text-[10px]">{typeInfo?.label || promo.type}</Badge>
                                  <Badge variant="outline" className="text-[10px]">
                                    {promo.type.includes("percent") ? `${promo.value}%` : `$${promo.value}`}
                                  </Badge>
                                  <Badge variant="outline" className="text-[10px] capitalize">{usageType.replace(/_/g, " ")}</Badge>
                                </div>
                                {promo.description && <p className="text-xs text-muted-foreground mb-2">{promo.description}</p>}
                                <div className="flex items-center gap-4 text-xs text-muted-foreground flex-wrap">
                                  {promo.validFrom && <span>From: {new Date(promo.validFrom).toLocaleDateString()}</span>}
                                  {promo.validTo && <span>To: {new Date(promo.validTo).toLocaleDateString()}</span>}
                                  <span className="flex items-center gap-1"><Copy className="h-3 w-3" />{activeCodes.length} active code{activeCodes.length !== 1 ? "s" : ""}</span>
                                  <span className="flex items-center gap-1"><CheckCircle className="h-3 w-3" />{totalRedemptions} redemption{totalRedemptions !== 1 ? "s" : ""}</span>
                                  {conditions.firstTimeOnly && <Badge variant="secondary" className="text-[9px]">First-time only</Badge>}
                                  {conditions.minSpend && <Badge variant="secondary" className="text-[9px]">Min. ${conditions.minSpend}</Badge>}
                                  {eligibility.roles?.length > 0 && <Badge variant="secondary" className="text-[9px]">Roles: {eligibility.roles.join(", ")}</Badge>}
                                  {eligibility.groups?.length > 0 && <Badge variant="secondary" className="text-[9px]">Groups: {eligibility.groups.length}</Badge>}
                                </div>
                              </div>
                              <div className="flex gap-1.5 shrink-0">
                                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => {
                                  setCodeGenForm(f => ({ ...f, promotionId: promo.id }));
                                  setShowCodeGenDialog(true);
                                }}>
                                  <Copy className="h-3 w-3 mr-1" />Codes
                                </Button>
                                <Button variant="ghost" size="sm" className="h-7 text-xs text-red-500" onClick={() => setPromotionToDelete({ id: promo.id, name: promo.name })}>
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="codes">
            <Card>
              <CardHeader>
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-gradient-to-br from-emerald-500 to-teal-600 rounded-lg">
                    <Copy className="h-5 w-5 text-white" />
                  </div>
                  <div>
                    <CardTitle className="text-xl">Promo Code Inventory</CardTitle>
                    <CardDescription>Serial-number driven codes — generate single reusable codes or batch unique one-time codes tied to promotions</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {promoCodes.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">
                    <Copy className="h-12 w-12 mx-auto mb-3 opacity-50" />
                    <p className="text-lg font-medium">No promo codes yet</p>
                    <p className="text-sm mb-4">{promotions.length === 0 ? "Create a promotion first, then generate codes for it" : "Generate serial or unique codes for your promotions"}</p>
                    {promotions.length > 0 && (
                      <Button onClick={() => setShowCodeGenDialog(true)} size="sm">
                        <Plus className="h-4 w-4 mr-1" /> Generate Codes
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <div className="bg-muted/50 rounded-lg p-3 text-center">
                        <div className="text-xl font-bold">{promoCodes.length}</div>
                        <div className="text-xs text-muted-foreground">Total Codes</div>
                      </div>
                      <div className="bg-muted/50 rounded-lg p-3 text-center">
                        <div className="text-xl font-bold text-green-600">{promoCodes.filter(c => c.status === "active").length}</div>
                        <div className="text-xs text-muted-foreground">Active</div>
                      </div>
                      <div className="bg-muted/50 rounded-lg p-3 text-center">
                        <div className="text-xl font-bold text-blue-600">{promoCodes.filter(c => c.codeType === "serial").length}</div>
                        <div className="text-xs text-muted-foreground">Serial (Reusable)</div>
                      </div>
                      <div className="bg-muted/50 rounded-lg p-3 text-center">
                        <div className="text-xl font-bold text-purple-600">{promoCodes.reduce((s, c) => s + (c.currentRedemptions || 0), 0)}</div>
                        <div className="text-xs text-muted-foreground">Total Redemptions</div>
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <a href="/api/promo-codes/export" target="_blank" rel="noopener noreferrer">
                        <Button variant="outline" size="sm">
                          <FileText className="h-3.5 w-3.5 mr-1" /> Export CSV
                        </Button>
                      </a>
                    </div>

                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Code</TableHead>
                          <TableHead>Promotion</TableHead>
                          <TableHead>Type</TableHead>
                          <TableHead>Redemptions</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Expires</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {promoCodes.map((code) => {
                          const linkedPromo = promotions.find(p => p.id === code.promotionId);
                          const isExpired = code.expiresAt && new Date(code.expiresAt) < new Date();
                          const isMaxedOut = code.maxRedemptions && (code.currentRedemptions || 0) >= code.maxRedemptions;
                          return (
                            <TableRow key={code.id} className={isExpired || isMaxedOut ? "opacity-60" : ""}>
                              <TableCell>
                                <span className="font-mono font-bold text-sm tracking-wide">{code.code}</span>
                              </TableCell>
                              <TableCell className="text-sm">
                                {linkedPromo ? (
                                  <div>
                                    <div className="font-medium text-xs">{linkedPromo.name}</div>
                                    <div className="text-xs text-muted-foreground">{linkedPromo.type.includes("percent") ? `${linkedPromo.value}% off` : `$${linkedPromo.value}`}</div>
                                  </div>
                                ) : <span className="text-muted-foreground text-xs">Unknown</span>}
                              </TableCell>
                              <TableCell>
                                <Badge variant="outline" className="text-[10px]">
                                  {code.codeType === "serial" ? "Serial (Reusable)" : "Unique (One-time)"}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center gap-1 text-sm">
                                  <span className="font-medium">{code.currentRedemptions || 0}</span>
                                  <span className="text-muted-foreground">/ {code.maxRedemptions || "∞"}</span>
                                </div>
                                {isMaxedOut && <Badge className="text-[9px] bg-amber-100 text-amber-800 mt-0.5">Maxed Out</Badge>}
                              </TableCell>
                              <TableCell>
                                <Badge className={`text-[10px] ${code.status === "active" && !isExpired ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                                  {isExpired ? "Expired" : code.status}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-xs">
                                {code.expiresAt ? new Date(code.expiresAt).toLocaleDateString() : "No expiry"}
                              </TableCell>
                              <TableCell className="text-right">
                                <Button variant="ghost" size="sm" className="h-7 text-xs text-red-500" onClick={() => deleteCodeMutation.mutate(code.id)}>
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create New Campaign</DialogTitle>
            <DialogDescription>Set up a new campaign. You can configure audience and scheduling after creation.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Campaign Name</Label>
              <Input
                placeholder="e.g., Spring Promo 2026"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea
                placeholder="Brief description of this campaign..."
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>Campaign Type</Label>
              <Select value={newType} onValueChange={setNewType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="push_notification">Push Notification</SelectItem>
                  <SelectItem value="email">Email</SelectItem>
                  <SelectItem value="sms">SMS</SelectItem>
                  <SelectItem value="in_app">In-App Message</SelectItem>
                  <SelectItem value="plan_upgrade">Plan Upgrade</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button
              onClick={() => createMutation.mutate()}
              disabled={!newName || createMutation.isPending}
            >
              {createMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Create Campaign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showPromotionDialog} onOpenChange={setShowPromotionDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingPromotion ? "Edit Promotion" : "New Promotion"}</DialogTitle>
            <DialogDescription>Create a promotional offer — from discounts to data bonuses, feature unlocks, and more</DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[65vh] pr-4">
          <div className="space-y-4">
            <div>
              <Label>Name</Label>
              <Input value={promotionForm.name} onChange={e => setPromotionForm(f => ({ ...f, name: e.target.value }))} placeholder="25% Off First Month" />
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={promotionForm.description} onChange={e => setPromotionForm(f => ({ ...f, description: e.target.value }))} placeholder="Describe what this promotion offers..." rows={2} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Promotion Type</Label>
                <Select value={promotionForm.type} onValueChange={v => setPromotionForm(f => ({ ...f, type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PROMOTION_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.icon} {t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{promotionForm.type === "percentage_discount" ? "Discount %" : promotionForm.type === "bonus_data" ? "Bonus GB" : promotionForm.type === "free_trial" ? "Trial Days" : "Value"}</Label>
                <Input type="number" value={promotionForm.value} onChange={e => setPromotionForm(f => ({ ...f, value: e.target.value }))} placeholder={promotionForm.type === "percentage_discount" ? "25" : "10"} />
              </div>
            </div>

            <Separator />
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">Usage Rules</p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Usage Type</Label>
                <Select value={promotionForm.usageType} onValueChange={v => setPromotionForm(f => ({ ...f, usageType: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {USAGE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {promotionForm.usageType === "multi_use" && (
                <div>
                  <Label>Max Uses Per User</Label>
                  <Input type="number" value={promotionForm.maxRedemptionsPerUser} onChange={e => setPromotionForm(f => ({ ...f, maxRedemptionsPerUser: e.target.value }))} min={1} />
                </div>
              )}
              <div>
                <Label>Status</Label>
                <Select value={promotionForm.status} onValueChange={v => setPromotionForm(f => ({ ...f, status: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="inactive">Inactive</SelectItem>
                    <SelectItem value="expired">Expired</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Valid From</Label>
                <Input type="date" value={promotionForm.validFrom} onChange={e => setPromotionForm(f => ({ ...f, validFrom: e.target.value }))} />
              </div>
              <div>
                <Label>Valid To</Label>
                <Input type="date" value={promotionForm.validTo} onChange={e => setPromotionForm(f => ({ ...f, validTo: e.target.value }))} />
              </div>
            </div>

            <div>
              <Label>Link to Campaign (optional)</Label>
              <Select value={promotionForm.campaignId || "none"} onValueChange={v => setPromotionForm(f => ({ ...f, campaignId: v === "none" ? "" : v }))}>
                <SelectTrigger><SelectValue placeholder="Select campaign" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No campaign</SelectItem>
                  {campaignsList.map((c: Campaign) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <Separator />
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">Eligibility (who can use this)</p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs">Specific User IDs</Label>
                <Input value={promotionForm.eligibility.userIds} onChange={e => setPromotionForm(f => ({ ...f, eligibility: { ...f.eligibility, userIds: e.target.value } }))} placeholder="Comma-separated user IDs" className="text-xs" />
                <p className="text-[10px] text-muted-foreground mt-1">Leave empty for all users</p>
              </div>
              <div>
                <Label className="text-xs">Roles</Label>
                <Input value={promotionForm.eligibility.roles} onChange={e => setPromotionForm(f => ({ ...f, eligibility: { ...f.eligibility, roles: e.target.value } }))} placeholder="e.g., user, admin" className="text-xs" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs">Groups</Label>
                <Input value={promotionForm.eligibility.groups} onChange={e => setPromotionForm(f => ({ ...f, eligibility: { ...f.eligibility, groups: e.target.value } }))} placeholder="Group IDs" className="text-xs" />
              </div>
              <div>
                <Label className="text-xs">Plans</Label>
                <Input value={promotionForm.eligibility.plans} onChange={e => setPromotionForm(f => ({ ...f, eligibility: { ...f.eligibility, plans: e.target.value } }))} placeholder="Plan IDs" className="text-xs" />
              </div>
            </div>

            <Separator />
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">Conditions</p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs">Minimum Spend</Label>
                <Input type="number" value={promotionForm.conditions.minSpend} onChange={e => setPromotionForm(f => ({ ...f, conditions: { ...f.conditions, minSpend: e.target.value } }))} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-xs">Eligible Plans</Label>
                <Input value={promotionForm.conditions.eligiblePlans} onChange={e => setPromotionForm(f => ({ ...f, conditions: { ...f.conditions, eligiblePlans: e.target.value } }))} placeholder="Plan IDs comma-separated" />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input type="checkbox" id="firstTimeOnly" checked={promotionForm.conditions.firstTimeOnly} onChange={e => setPromotionForm(f => ({ ...f, conditions: { ...f.conditions, firstTimeOnly: e.target.checked } }))} />
              <Label htmlFor="firstTimeOnly" className="text-sm">First-time customers only</Label>
            </div>
          </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPromotionDialog(false)}>Cancel</Button>
            <Button onClick={handleSavePromotion} disabled={!promotionForm.name || !promotionForm.value || createPromotionMutation.isPending}>
              {createPromotionMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              <Save className="h-4 w-4 mr-1" /> Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showCodeGenDialog} onOpenChange={setShowCodeGenDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Generate Promo Codes</DialogTitle>
            <DialogDescription>Create serial or unique promo codes for a promotion</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Promotion</Label>
              <Select value={codeGenForm.promotionId} onValueChange={v => setCodeGenForm(f => ({ ...f, promotionId: v }))}>
                <SelectTrigger><SelectValue placeholder="Select promotion" /></SelectTrigger>
                <SelectContent>
                  {promotions.map((p: Promotion) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Code Type</Label>
              <Select value={codeGenForm.codeType} onValueChange={v => setCodeGenForm(f => ({ ...f, codeType: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="serial">Serial (single reusable code)</SelectItem>
                  <SelectItem value="unique">Unique (batch single-use codes)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {codeGenForm.codeType === "serial" ? (
              <>
                <div>
                  <Label>Code (leave empty to auto-generate)</Label>
                  <Input value={codeGenForm.code} onChange={e => setCodeGenForm(f => ({ ...f, code: e.target.value }))} placeholder="SUMMER25" />
                </div>
                <div>
                  <Label>Max Redemptions</Label>
                  <Input type="number" value={codeGenForm.maxRedemptions} onChange={e => setCodeGenForm(f => ({ ...f, maxRedemptions: parseInt(e.target.value) || 1 }))} />
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>Number of Codes</Label>
                    <Input type="number" value={codeGenForm.count} onChange={e => setCodeGenForm(f => ({ ...f, count: parseInt(e.target.value) || 10 }))} min={1} max={10000} />
                  </div>
                  <div>
                    <Label>Code Length</Label>
                    <Input type="number" value={codeGenForm.length} onChange={e => setCodeGenForm(f => ({ ...f, length: parseInt(e.target.value) || 8 }))} min={4} max={16} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>Prefix</Label>
                    <Input value={codeGenForm.prefix} onChange={e => setCodeGenForm(f => ({ ...f, prefix: e.target.value }))} placeholder="PROMO" />
                  </div>
                  <div>
                    <Label>Character Set</Label>
                    <Select value={codeGenForm.characterSet} onValueChange={v => setCodeGenForm(f => ({ ...f, characterSet: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="alphanumeric">Alphanumeric</SelectItem>
                        <SelectItem value="alpha">Letters Only</SelectItem>
                        <SelectItem value="numeric">Numbers Only</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </>
            )}
            <div>
              <Label>Expires At (optional)</Label>
              <Input type="date" value={codeGenForm.expiresAt} onChange={e => setCodeGenForm(f => ({ ...f, expiresAt: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCodeGenDialog(false)}>Cancel</Button>
            <Button onClick={handleGenerateCodes} disabled={!codeGenForm.promotionId || generateCodesMutation.isPending}>
              {generateCodesMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Generate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showValidateDialog} onOpenChange={(open) => { setShowValidateDialog(open); if (!open) { setValidateCode(""); setValidationResult(null); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Validate Promo Code</DialogTitle>
            <DialogDescription>Check if a promo code is valid and redeemable</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex gap-2">
              <Input value={validateCode} onChange={e => setValidateCode(e.target.value)} placeholder="Enter promo code..." className="font-mono" />
              <Button onClick={() => validateCodeMutation.mutate(validateCode)} disabled={!validateCode || validateCodeMutation.isPending}>
                {validateCodeMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Check"}
              </Button>
            </div>
            {validationResult && (
              <Card className={validationResult.valid ? "border-green-200 dark:border-green-800" : "border-red-200 dark:border-red-800"}>
                <CardContent className="p-4">
                  <div className="flex items-center gap-2 mb-2">
                    {validationResult.valid ? (
                      <CheckCircle2 className="h-5 w-5 text-green-600" />
                    ) : (
                      <XCircle className="h-5 w-5 text-red-600" />
                    )}
                    <span className="font-medium">{validationResult.valid ? "Valid" : "Invalid"}</span>
                  </div>
                  {validationResult.reason && <p className="text-sm text-gray-600 dark:text-gray-400">{validationResult.reason}</p>}
                  {validationResult.promotion && (
                    <div className="mt-2 text-sm">
                      <p>Promotion: <span className="font-medium">{validationResult.promotion.name}</span></p>
                      <p>Type: {validationResult.promotion.type}</p>
                      <p>Value: {validationResult.promotion.value}</p>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!analyticsCampaign} onOpenChange={() => setAnalyticsCampaign(null)}>
        <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto">
          {analyticsCampaign && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <BarChart3 className="h-5 w-5 text-blue-500" />
                  Campaign Analytics: {analyticsCampaign.name}
                </DialogTitle>
                <DialogDescription>
                  Performance metrics and delivery log for this campaign
                  {(analyticsCampaign as any).sentAt && ` — Sent ${new Date((analyticsCampaign as any).sentAt).toLocaleString()}`}
                </DialogDescription>
              </DialogHeader>
              <CampaignAnalyticsDashboard campaign={analyticsCampaign} />
            </>
          )}
        </DialogContent>
      </Dialog>

      <DecisionRationaleDialog
        open={!!promotionToDelete}
        onOpenChange={(o) => !o && setPromotionToDelete(null)}
        title="Delete promotion"
        description={promotionToDelete ? `Permanently delete promotion "${promotionToDelete.name}". Add a one-sentence reason for the decision log.` : ""}
        actionLabel="Delete promotion"
        destructive
        isPending={deletePromotionMutation.isPending}
        onConfirm={(decision) => promotionToDelete && deletePromotionMutation.mutate({ id: promotionToDelete.id, decision })}
      />
    </div>
  );
}
