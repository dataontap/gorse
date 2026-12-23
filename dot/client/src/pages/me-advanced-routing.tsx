import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  GitBranch,
  Users,
  Bot,
  Mic,
  Phone,
  CalendarClock,
  Plus,
  Trash2,
  Loader2,
  Play,
  ArrowLeft,
  ArrowRight,
  XCircle,
  Upload,
  Square,
  CheckCircle2,
} from "lucide-react";
import { Link } from "wouter";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { ScheduledOutboundCall } from "@shared/schema";
import CommunicationsSettings from "@/components/communications/communications-settings";
import type { CommunicationsScope } from "@shared/communications-policy";

type HuntDestination = {
  order?: number;
  destination: string;
  type: "phone" | "sip";
  ringTimeout: number;
};

type RoutingConfig = {
  enableAdvancedCallRouting: boolean;
  advancedCallRoutingEndpoint: string | null;
  enableHuntGroup: boolean;
  huntGroupDestinations: HuntDestination[];
  huntGroupFallbackToAgent: boolean;
  enableAiVoiceAgent: boolean;
  aiVoiceAgentTrigger: string;
  aiVoiceAgentGreeting: string | null;
  aiVoiceAgentLanguage: string;
  aiVoiceAgentTone: string;
  aiVoiceAgentInstructions: string | null;
  aiVoiceAgentVoice: string;
  callHandlingRules?: Record<string, { enabled?: boolean; eventId?: number; updatedAt?: string }>;
};

type VoicePreset = { id: string; label: string; description: string };

type VoiceCloneInfo = { name: string; status: string; createdAt: string };

type RoutingResponse = {
  hasSubscription: boolean;
  planId: string | null;
  planName?: string;
  subscriptionStatus?: string;
  config: RoutingConfig | null;
  voices: VoicePreset[];
  voiceClone?: VoiceCloneInfo | null;
  scope?: CommunicationsScope;
  revision?: number;
};

// Public-domain reading passage shown while recording (Kenneth Grahame,
// "The Wind in the Willows", 1908 — public domain).
const READING_PASSAGE = `The Mole had been working very hard all the morning, spring-cleaning his little home. First with brooms, then with dusters; then on ladders and steps and chairs, with a brush and a pail of whitewash; till he had dust in his throat and eyes, and splashes of whitewash all over his black fur, and an aching back and weary arms. Spring was moving in the air above and in the earth below and around him, penetrating even his dark and lowly little house with its spirit of divine discontent and longing. It was small wonder, then, that he suddenly flung down his brush on the floor, said "Bother!" and "O blow!" and also "Hang spring-cleaning!" and bolted out of the house without even waiting to put on his coat. Something up above was calling him imperiously, and he made for the steep little tunnel which answered in his case to the gravelled carriage-drive owned by animals whose residences are nearer to the sun and air. So he scraped and scratched and scrabbled and scrooged and then he scrooged again and scrabbled and scratched and scraped, working busily with his little paws and muttering to himself, "Up we go! Up we go!" till at last, pop! his snout came out into the sunlight, and he found himself rolling in the warm grass of a great meadow.`;

const MIN_RECORD_SECONDS = 60;
const MAX_RECORD_SECONDS = 180;

const VOICES: readonly string[] = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"];

export default function MeAdvancedRouting() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const {data:sessionUser}=useQuery<any>({queryKey:["/api/auth/user"]});

  const scopesQuery = useQuery<{scopes:(CommunicationsScope & {planName?:string})[]}>({
    queryKey: ["communications-scopes",String(sessionUser?.id??sessionUser?.userId??"unknown-account"),String(sessionUser?.role??"unknown-role")],
    queryFn: async () => {
      const r=await fetch("/api/v1/me/communications/scopes",{credentials:"include"});
      if(!r.ok) throw new Error("Could not load communications scopes");
      return r.json();
    },
    enabled: !!sessionUser,
  });
  const [scopeKey,setScopeKey]=useState("");
  const selectedScope=scopesQuery.isSuccess?scopesQuery.data.scopes.find(s=>`${s.subscriptionId}:${s.lineId}`===scopeKey):undefined;
  const routingQuery = useQuery<RoutingResponse>({
    queryKey: ["/api/v1/me/advanced-routing",String(sessionUser?.id??sessionUser?.userId??"unknown-account"),String(sessionUser?.role??"unknown-role"), selectedScope?.subscriptionId, selectedScope?.lineId],
    enabled: !!selectedScope,
    queryFn: async () => {
      const r=await fetch(`/api/v1/me/advanced-routing?subscriptionId=${selectedScope!.subscriptionId}&lineId=${encodeURIComponent(selectedScope!.lineId)}`,{credentials:"include"});
      const body=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(body?.message||"Could not load routing preferences");
      return body;
    },
  });

  const callsQuery = useQuery<ScheduledOutboundCall[]>({
    queryKey: ["/api/v1/me/advanced-routing/scheduled-calls"],
  });

  // Local editable form state, seeded from the server config.
  const [form, setForm] = useState<RoutingConfig | null>(null);
  useEffect(() => {
    setForm(null);
    setScopeKey("");
  }, [sessionUser?.id, sessionUser?.userId, sessionUser?.role]);
  useEffect(() => {
    if (routingQuery.data?.config && !form) {
      setForm(routingQuery.data.config);
    }
  }, [routingQuery.data, form]);

  const set = <K extends keyof RoutingConfig>(key: K, value: RoutingConfig[K]) =>
    setForm((f) => (f ? { ...f, [key]: value } : f));

  // ---- Scheduled calls form ----
  const [recipient, setRecipient] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [purpose, setPurpose] = useState("");
  const [recurrence, setRecurrence] = useState("none");

  const createCallMutation = useMutation({
    mutationFn: async () =>
      apiRequest("POST", "/api/v1/me/advanced-routing/scheduled-calls", {
        recipient,
        scheduledAt: new Date(scheduledAt).toISOString(),
        purpose: purpose || null,
        recurrence,
      }),
    onSuccess: async () => {
      toast({ title: t("subscriber.advRouting.sched.created") });
      setRecipient("");
      setScheduledAt("");
      setPurpose("");
      setRecurrence("none");
      await queryClient.invalidateQueries({
        queryKey: ["/api/v1/me/advanced-routing/scheduled-calls"],
      });
    },
    onError: (err: any) => {
      toast({
        title: t("common.error"),
        description: err?.message || "",
        variant: "destructive",
      });
    },
  });

  const cancelCallMutation = useMutation({
    mutationFn: async (id: number) =>
      apiRequest("POST", `/api/v1/me/advanced-routing/scheduled-calls/${id}/cancel`),
    onSuccess: async () => {
      toast({ title: t("subscriber.advRouting.sched.cancelled") });
      await queryClient.invalidateQueries({
        queryKey: ["/api/v1/me/advanced-routing/scheduled-calls"],
      });
    },
    onError: (err: any) => {
      toast({
        title: t("common.error"),
        description: err?.message || "",
        variant: "destructive",
      });
    },
  });

  // ---- Voice preview ----
  const [previewLoading, setPreviewLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    };
  }, []);

  async function playPreview() {
    if (!form) return;
    const text =
      (form.aiVoiceAgentGreeting || "").trim() ||
      t("subscriber.advRouting.voice.defaultGreeting");
    setPreviewLoading(true);
    try {
      const res = await fetch("/api/v1/me/advanced-routing/voice-preview", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          voice: form.aiVoiceAgentVoice,
          language: form.aiVoiceAgentLanguage,
        }),
      });
      if (!res.ok) {
        let msg = t("subscriber.advRouting.voice.previewFailed");
        try {
          const j = await res.json();
          if (j?.message) msg = j.message;
        } catch {}
        throw new Error(msg);
      }
      const blob = await res.blob();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      if (!audioRef.current) audioRef.current = new Audio();
      audioRef.current.src = url;
      await audioRef.current.play();
    } catch (err: any) {
      toast({
        title: t("common.error"),
        description: err?.message || t("subscriber.advRouting.voice.previewFailed"),
        variant: "destructive",
      });
    } finally {
      setPreviewLoading(false);
    }
  }

  // ---- Voice clone (record / upload / delete) ----
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneName, setCloneName] = useState("");
  const [cloneConsent, setCloneConsent] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<BlobPart[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordSecondsRef = useRef(0);

  useEffect(() => {
    return () => {
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      const rec = mediaRecorderRef.current;
      if (rec && rec.state !== "inactive") rec.stop();
      rec?.stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recordChunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) recordChunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(recordChunksRef.current, { type: rec.mimeType || "audio/webm" });
        setRecordedBlob(blob);
        setRecording(false);
        if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      };
      mediaRecorderRef.current = rec;
      setRecordedBlob(null);
      setUploadFile(null);
      setRecordSeconds(0);
      recordSecondsRef.current = 0;
      setRecording(true);
      rec.start(1000);
      recordTimerRef.current = setInterval(() => {
        recordSecondsRef.current += 1;
        setRecordSeconds(recordSecondsRef.current);
        if (recordSecondsRef.current >= MAX_RECORD_SECONDS) stopRecording();
      }, 1000);
    } catch {
      toast({
        title: t("common.error"),
        description: t("subscriber.advRouting.clone.micDenied"),
        variant: "destructive",
      });
    }
  }

  function stopRecording() {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") rec.stop();
    if (recordTimerRef.current) clearInterval(recordTimerRef.current);
  }

  function discardRecording() {
    setRecordedBlob(null);
    setRecordSeconds(0);
    recordSecondsRef.current = 0;
  }

  const createCloneMutation = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      if (uploadFile) {
        fd.append("audio", uploadFile, uploadFile.name);
      } else if (recordedBlob) {
        const ext = recordedBlob.type.includes("mp4") ? "m4a" : "webm";
        fd.append("audio", recordedBlob, `recording.${ext}`);
      } else {
        throw new Error(t("subscriber.advRouting.clone.noAudio"));
      }
      fd.append("name", cloneName.trim() || "My Voice");
      fd.append("consent", String(cloneConsent));
      const res = await fetch("/api/v1/me/advanced-routing/voice-clone", {
        method: "POST",
        credentials: "include",
        body: fd,
      });
      if (!res.ok) {
        let msg = t("subscriber.advRouting.clone.createFailed");
        try {
          const j = await res.json();
          if (j?.message) msg = j.message;
        } catch {}
        throw new Error(msg);
      }
      return res.json();
    },
    onSuccess: async () => {
      toast({
        title: t("subscriber.advRouting.clone.createdTitle"),
        description: t("subscriber.advRouting.clone.createdDetail"),
      });
      setCloneOpen(false);
      discardRecording();
      setUploadFile(null);
      setCloneConsent(false);
      set("aiVoiceAgentVoice", "my_voice");
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/advanced-routing"] });
    },
    onError: (err: any) => {
      toast({
        title: t("common.error"),
        description: err?.message || t("subscriber.advRouting.clone.createFailed"),
        variant: "destructive",
      });
    },
  });

  const deleteCloneMutation = useMutation({
    mutationFn: async () => apiRequest("DELETE", "/api/v1/me/advanced-routing/voice-clone"),
    onSuccess: async () => {
      toast({ title: t("subscriber.advRouting.clone.deletedTitle") });
      if (form?.aiVoiceAgentVoice === "my_voice") set("aiVoiceAgentVoice", "alloy");
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/advanced-routing"] });
    },
    onError: (err: any) => {
      toast({ title: t("common.error"), description: err?.message || "", variant: "destructive" });
    },
  });

  const canSubmitClone =
    cloneConsent &&
    !createCloneMutation.isPending &&
    (!!uploadFile || (!!recordedBlob && recordSeconds >= MIN_RECORD_SECONDS));

  const calls = callsQuery.data ?? [];
  const now = Date.now();
  const upcoming = calls.filter(
    (c) => c.status === "scheduled" && new Date(c.scheduledAt as any).getTime() >= now,
  );
  const past = calls.filter(
    (c) => c.status !== "scheduled" || new Date(c.scheduledAt as any).getTime() < now,
  );

  const isLoading = !sessionUser || scopesQuery.isLoading || routingQuery.isLoading || (!form && !!routingQuery.data?.config);
  const noSubscription = scopesQuery.isSuccess && scopesQuery.data.scopes.length===0;
  const scopeNotSelected = scopesQuery.isSuccess && scopesQuery.data.scopes.length>0 && !selectedScope;

  return (
    <SubscriberLayout>
      <div className="space-y-6 max-w-4xl">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <GitBranch className="h-6 w-6 text-primary" />
              {t("subscriber.advRouting.title")}
            </h1>
            <p className="text-muted-foreground">{t("subscriber.advRouting.subtitle")}</p>
            {routingQuery.data?.planName && (
              <p className="text-sm text-muted-foreground mt-1">
                {t("subscriber.network.services.plan")}:{" "}
                <span className="font-medium text-foreground">
                  {routingQuery.data.planName}
                </span>
              </p>
            )}
          </div>
          <Link href="/me/network?tab=settings">
            <Button variant="outline" size="sm" data-testid="button-back-to-network">
              <ArrowLeft className="h-4 w-4 mr-1.5" />
              {t("subscriber.advRouting.backToNetwork")}
            </Button>
          </Link>
        </div>

        <CommunicationsSettings scopeKey={scopeKey} onScopeChange={next=>{setScopeKey(next);setForm(null);}} />

        {isLoading ? (
          <div className="space-y-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-40 w-full rounded-lg" />
            ))}
          </div>
        ) : scopesQuery.isError ? (
          <Card><CardContent className="py-8 text-center text-destructive">{(scopesQuery.error as Error).message}<Button variant="link" onClick={()=>scopesQuery.refetch()}>Retry</Button></CardContent></Card>
        ) : scopeNotSelected ? (
          <Card><CardContent className="py-8 text-center text-muted-foreground">Choose the exact subscription and line in Communications settings above to load voice preferences.</CardContent></Card>
        ) : noSubscription ? (
          <Card>
            <CardContent className="py-10 text-center text-muted-foreground">
              {t("subscriber.network.services.none")}
            </CardContent>
          </Card>
        ) : routingQuery.isError ? (
          <Card><CardContent className="py-8 text-center text-destructive">{(routingQuery.error as Error).message}<Button variant="link" onClick={()=>routingQuery.refetch()}>Retry</Button></CardContent></Card>
        ) : form ? (
          <>
            {/* 1 — Advanced Call Routing */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg flex items-center gap-2">
                  <Phone className="h-5 w-5 text-indigo-600" />
                  {t("subscriber.advRouting.acr.title")}
                </CardTitle>
                <CardDescription>{t("subscriber.advRouting.acr.subtitle")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between p-4 rounded-lg border">
                  <div>
                    <div className="font-medium">{t("subscriber.advRouting.acr.toggle")}</div>
                    <p className="text-sm text-muted-foreground">
                      {t("subscriber.advRouting.acr.toggleHint")}
                    </p>
                  </div>
                  <Switch
                    checked={form.enableAdvancedCallRouting}
                    onCheckedChange={(v) => set("enableAdvancedCallRouting", v)}
                    data-testid="switch-acr"
                  />
                </div>
                {form.enableAdvancedCallRouting && (
                  <div className="space-y-2">
                    <Label>{t("subscriber.advRouting.acr.endpoint")}</Label>
                    <Input
                      placeholder="https://api.example.com/call-routing"
                      value={form.advancedCallRoutingEndpoint || ""}
                      onChange={(e) =>
                        set("advancedCallRoutingEndpoint", e.target.value || null)
                      }
                      data-testid="input-acr-endpoint"
                    />
                    <p className="text-xs text-muted-foreground">
                      {t("subscriber.advRouting.acr.endpointHint")}
                    </p>
                  </div>
                )}
                {Object.entries(routingQuery.data?.config?.callHandlingRules || {})
                  .filter(([, rule]) => rule?.enabled)
                  .map(([key]) => (
                    <div
                      key={key}
                      className="flex items-center justify-between gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm"
                      data-testid={`acr-event-rule-${key}`}
                    >
                      <div>
                        <div className="font-medium">
                          {key === "personal_circle_only" ? "Personal circle only" : "Quiet window"}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Scheduled from your contextual connectivity events.
                        </div>
                      </div>
                      <Link to="/me/network?tab=settings">
                        <Button size="sm" variant="outline">Manage</Button>
                      </Link>
                    </div>
                  ))}
              </CardContent>
            </Card>

            {/* 2 — Hunt Group */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg flex items-center gap-2">
                  <Users className="h-5 w-5 text-indigo-500" />
                  {t("subscriber.advRouting.hunt.title")}
                </CardTitle>
                <CardDescription>{t("subscriber.advRouting.hunt.subtitle")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between p-4 rounded-lg border">
                  <div>
                    <div className="font-medium">{t("subscriber.advRouting.hunt.toggle")}</div>
                    <p className="text-sm text-muted-foreground">
                      {t("subscriber.advRouting.hunt.toggleHint")}
                    </p>
                  </div>
                  <Switch
                    checked={form.enableHuntGroup}
                    onCheckedChange={(v) => set("enableHuntGroup", v)}
                    data-testid="switch-hunt-group"
                  />
                </div>

                {form.enableHuntGroup && (
                  <div className="space-y-4">
                    {/* Call flow */}
                    <div className="bg-indigo-50 dark:bg-indigo-950/30 rounded-lg p-4">
                      <h5 className="text-sm font-medium mb-3">
                        {t("subscriber.advRouting.hunt.flow")}
                      </h5>
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <div className="flex items-center gap-1 px-3 py-1.5 bg-green-100 text-green-800 rounded-full">
                          <Phone className="w-3 h-3" />
                          <span>{t("subscriber.advRouting.hunt.incoming")}</span>
                        </div>
                        <ArrowRight className="w-4 h-4 text-muted-foreground" />
                        {form.huntGroupDestinations.map((dest, index) => (
                          <div key={index} className="flex items-center gap-2">
                            <div className="px-3 py-1.5 bg-blue-100 text-blue-800 rounded-full">
                              {dest.destination ||
                                `${t("subscriber.advRouting.hunt.destination")} ${index + 1}`}
                            </div>
                            <ArrowRight className="w-4 h-4 text-muted-foreground" />
                          </div>
                        ))}
                        <div className="flex items-center gap-1 px-3 py-1.5 bg-purple-100 text-purple-800 rounded-full">
                          <Bot className="w-3 h-3" />
                          <span>{t("subscriber.advRouting.aiAgent.title")}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between">
                      <Label className="text-sm font-medium">
                        {t("subscriber.advRouting.hunt.destinations")}
                      </Label>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          set("huntGroupDestinations", [
                            ...form.huntGroupDestinations,
                            {
                              order: form.huntGroupDestinations.length + 1,
                              destination: "",
                              type: "phone",
                              ringTimeout: 20,
                            },
                          ])
                        }
                        data-testid="button-add-destination"
                      >
                        <Plus className="w-4 h-4 mr-1" />
                        {t("subscriber.advRouting.hunt.add")}
                      </Button>
                    </div>

                    {form.huntGroupDestinations.length === 0 ? (
                      <div className="text-center py-6 bg-muted rounded-lg border-2 border-dashed">
                        <Users className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
                        <p className="text-sm text-muted-foreground">
                          {t("subscriber.advRouting.hunt.empty")}
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {form.huntGroupDestinations.map((dest, index) => (
                          <div
                            key={index}
                            className="flex items-center gap-3 p-3 bg-muted rounded-lg flex-wrap"
                            data-testid={`hunt-destination-${index}`}
                          >
                            <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center text-sm font-medium text-indigo-700 shrink-0">
                              {index + 1}
                            </div>
                            <Input
                              placeholder={t("subscriber.advRouting.hunt.destPlaceholder")}
                              value={dest.destination}
                              onChange={(e) => {
                                const next = [...form.huntGroupDestinations];
                                next[index] = { ...next[index], destination: e.target.value };
                                set("huntGroupDestinations", next);
                              }}
                              className="flex-1 min-w-40"
                            />
                            <Select
                              value={dest.type}
                              onValueChange={(value: "phone" | "sip") => {
                                const next = [...form.huntGroupDestinations];
                                next[index] = { ...next[index], type: value };
                                set("huntGroupDestinations", next);
                              }}
                            >
                              <SelectTrigger className="w-28">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="phone">
                                  {t("subscriber.advRouting.hunt.phone")}
                                </SelectItem>
                                <SelectItem value="sip">SIP</SelectItem>
                              </SelectContent>
                            </Select>
                            <div className="flex items-center gap-2">
                              <Input
                                type="number"
                                min={5}
                                max={120}
                                value={dest.ringTimeout}
                                onChange={(e) => {
                                  const next = [...form.huntGroupDestinations];
                                  next[index] = {
                                    ...next[index],
                                    ringTimeout: Math.min(
                                      120,
                                      Math.max(5, parseInt(e.target.value) || 20),
                                    ),
                                  };
                                  set("huntGroupDestinations", next);
                                }}
                                className="w-20"
                              />
                              <span className="text-xs text-muted-foreground">
                                {t("subscriber.advRouting.hunt.seconds")}
                              </span>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                set(
                                  "huntGroupDestinations",
                                  form.huntGroupDestinations.filter((_, i) => i !== index),
                                )
                              }
                            >
                              <Trash2 className="w-4 h-4 text-red-500" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-between p-3 rounded-lg border">
                      <div>
                        <div className="text-sm font-medium">
                          {t("subscriber.advRouting.hunt.fallback")}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {t("subscriber.advRouting.hunt.fallbackHint")}
                        </p>
                      </div>
                      <Switch
                        checked={form.huntGroupFallbackToAgent}
                        onCheckedChange={(v) => set("huntGroupFallbackToAgent", v)}
                        data-testid="switch-hunt-fallback"
                      />
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* 3 — AI Voice Agent */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg flex items-center gap-2">
                  <Bot className="h-5 w-5 text-purple-600" />
                  {t("subscriber.advRouting.aiAgent.title")}
                </CardTitle>
                <CardDescription>{t("subscriber.advRouting.aiAgent.subtitle")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between p-4 rounded-lg border">
                  <div>
                    <div className="font-medium">
                      {t("subscriber.advRouting.aiAgent.toggle")}
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {t("subscriber.advRouting.aiAgent.toggleHint")}
                    </p>
                  </div>
                  <Switch
                    checked={form.enableAiVoiceAgent}
                    onCheckedChange={(v) => set("enableAiVoiceAgent", v)}
                    data-testid="switch-ai-agent"
                  />
                </div>

                {form.enableAiVoiceAgent && (
                  <div className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label>{t("subscriber.advRouting.aiAgent.trigger")}</Label>
                        <Select
                          value={form.aiVoiceAgentTrigger}
                          onValueChange={(v) => set("aiVoiceAgentTrigger", v)}
                        >
                          <SelectTrigger data-testid="select-ai-trigger">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="unanswered">
                              {t("subscriber.advRouting.aiAgent.trigger.unanswered")}
                            </SelectItem>
                            <SelectItem value="all_calls">
                              {t("subscriber.advRouting.aiAgent.trigger.all")}
                            </SelectItem>
                            <SelectItem value="manual">
                              {t("subscriber.advRouting.aiAgent.trigger.manual")}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2">
                        <Label>{t("subscriber.advRouting.aiAgent.language")}</Label>
                        <Select
                          value={form.aiVoiceAgentLanguage || "en-US"}
                          onValueChange={(v) => set("aiVoiceAgentLanguage", v)}
                        >
                          <SelectTrigger data-testid="select-ai-language">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="en-US">English (US)</SelectItem>
                            <SelectItem value="es-MX">Español (MX)</SelectItem>
                            <SelectItem value="fr-CA">Français (CA)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2 sm:col-span-2">
                        <Label>{t("subscriber.advRouting.aiAgent.tone")}</Label>
                        <Select
                          value={form.aiVoiceAgentTone || "professional"}
                          onValueChange={(v) => set("aiVoiceAgentTone", v)}
                        >
                          <SelectTrigger data-testid="select-ai-tone">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="professional">
                              {t("subscriber.advRouting.aiAgent.tone.professional")}
                            </SelectItem>
                            <SelectItem value="friendly">
                              {t("subscriber.advRouting.aiAgent.tone.friendly")}
                            </SelectItem>
                            <SelectItem value="casual">
                              {t("subscriber.advRouting.aiAgent.tone.casual")}
                            </SelectItem>
                            <SelectItem value="formal">
                              {t("subscriber.advRouting.aiAgent.tone.formal")}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label>{t("subscriber.advRouting.aiAgent.greeting")}</Label>
                      <Textarea
                        rows={2}
                        maxLength={1000}
                        placeholder={t("subscriber.advRouting.aiAgent.greetingPlaceholder")}
                        value={form.aiVoiceAgentGreeting || ""}
                        onChange={(e) => set("aiVoiceAgentGreeting", e.target.value || null)}
                        data-testid="input-ai-greeting"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>{t("subscriber.advRouting.aiAgent.instructions")}</Label>
                      <Textarea
                        rows={3}
                        maxLength={4000}
                        placeholder={t("subscriber.advRouting.aiAgent.instructionsPlaceholder")}
                        value={form.aiVoiceAgentInstructions || ""}
                        onChange={(e) =>
                          set("aiVoiceAgentInstructions", e.target.value || null)
                        }
                        data-testid="input-ai-instructions"
                      />
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* 4 — Voice Cloning */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg flex items-center gap-2">
                  <Mic className="h-5 w-5 text-rose-500" />
                  {t("subscriber.advRouting.voice.title")}
                </CardTitle>
                <CardDescription>{t("subscriber.advRouting.voice.subtitle")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {(routingQuery.data?.voices?.length
                    ? routingQuery.data.voices
                    : VOICES.map((id) => ({ id, label: id, description: "" }))
                  ).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => set("aiVoiceAgentVoice", v.id)}
                      className={`text-left rounded-lg border p-3 transition-colors ${
                        form.aiVoiceAgentVoice === v.id
                          ? "border-primary bg-primary/5 ring-1 ring-primary"
                          : "hover:bg-muted"
                      }`}
                      data-testid={`voice-option-${v.id}`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium">{v.label}</span>
                        {form.aiVoiceAgentVoice === v.id && (
                          <Badge className="bg-primary/10 text-primary border-primary/20">
                            {t("subscriber.advRouting.voice.selected")}
                          </Badge>
                        )}
                      </div>
                      {v.description && (
                        <p className="text-xs text-muted-foreground mt-1">{v.description}</p>
                      )}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={playPreview}
                    disabled={previewLoading}
                    data-testid="button-voice-preview"
                  >
                    {previewLoading ? (
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4 mr-2" />
                    )}
                    {previewLoading
                      ? t("subscriber.advRouting.voice.generating")
                      : t("subscriber.advRouting.voice.preview")}
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    {t("subscriber.advRouting.voice.previewHint")}
                  </p>
                </div>

                {/* ---- My Voice (clone) ---- */}
                <div className="border-t pt-4 space-y-3">
                  {routingQuery.data?.voiceClone ? (
                    <div
                      className="flex items-center justify-between gap-3 flex-wrap rounded-lg border p-3"
                      data-testid="voice-clone-status"
                    >
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                        <span className="font-medium text-sm">
                          {routingQuery.data.voiceClone.name}
                        </span>
                        <Badge className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20">
                          {t("subscriber.advRouting.clone.ready")}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setCloneOpen((v) => !v)}
                          data-testid="button-clone-replace"
                        >
                          {t("subscriber.advRouting.clone.replace")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => deleteCloneMutation.mutate()}
                          disabled={deleteCloneMutation.isPending}
                          data-testid="button-clone-delete"
                        >
                          {deleteCloneMutation.isPending ? (
                            <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                          ) : (
                            <Trash2 className="h-4 w-4 mr-1" />
                          )}
                          {t("common.delete")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    !cloneOpen && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setCloneOpen(true)}
                        data-testid="button-clone-start"
                      >
                        <Mic className="h-4 w-4 mr-2" />
                        {t("subscriber.advRouting.clone.create")}
                      </Button>
                    )
                  )}

                  {cloneOpen && (
                    <div className="rounded-lg border p-4 space-y-4" data-testid="clone-panel">
                      <div>
                        <h4 className="font-medium text-sm">
                          {t("subscriber.advRouting.clone.panelTitle")}
                        </h4>
                        <p className="text-xs text-muted-foreground mt-1">
                          {t("subscriber.advRouting.clone.panelSubtitle")}
                        </p>
                      </div>

                      <div className="space-y-2">
                        <Label>{t("subscriber.advRouting.clone.nameLabel")}</Label>
                        <Input
                          value={cloneName}
                          maxLength={60}
                          placeholder={t("subscriber.advRouting.clone.namePlaceholder")}
                          onChange={(e) => setCloneName(e.target.value)}
                          data-testid="input-clone-name"
                        />
                      </div>

                      {/* Reading passage */}
                      <div className="rounded-md bg-muted/50 p-3 max-h-48 overflow-y-auto">
                        <p className="text-xs font-medium mb-1">
                          {t("subscriber.advRouting.clone.passageTitle")}
                        </p>
                        <p className="text-sm leading-relaxed whitespace-pre-line">
                          {READING_PASSAGE}
                        </p>
                        <p className="text-xs text-muted-foreground mt-2 italic">
                          {t("subscriber.advRouting.clone.passageAttribution")}
                        </p>
                      </div>

                      {/* Recorder */}
                      <div className="flex items-center gap-3 flex-wrap">
                        {!recording ? (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={startRecording}
                            disabled={createCloneMutation.isPending}
                            data-testid="button-clone-record"
                          >
                            <Mic className="h-4 w-4 mr-2 text-rose-500" />
                            {recordedBlob
                              ? t("subscriber.advRouting.clone.reRecord")
                              : t("subscriber.advRouting.clone.record")}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="destructive"
                            onClick={stopRecording}
                            data-testid="button-clone-stop"
                          >
                            <Square className="h-4 w-4 mr-2" />
                            {t("subscriber.advRouting.clone.stop")}
                          </Button>
                        )}
                        {(recording || recordedBlob) && (
                          <span
                            className={`text-sm tabular-nums ${
                              recording ? "text-rose-500 font-medium" : "text-muted-foreground"
                            }`}
                            data-testid="text-clone-timer"
                          >
                            {Math.floor(recordSeconds / 60)}:
                            {String(recordSeconds % 60).padStart(2, "0")} /{" "}
                            {Math.floor(MIN_RECORD_SECONDS / 60)}:
                            {String(MIN_RECORD_SECONDS % 60).padStart(2, "0")}{" "}
                            {t("subscriber.advRouting.clone.minLabel")}
                          </span>
                        )}
                        {recordedBlob && !recording && recordSeconds < MIN_RECORD_SECONDS && (
                          <span className="text-xs text-destructive">
                            {t("subscriber.advRouting.clone.tooShort")}
                          </span>
                        )}
                        {recordedBlob && !recording && recordSeconds >= MIN_RECORD_SECONDS && (
                          <Badge className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20">
                            {t("subscriber.advRouting.clone.recordingReady")}
                          </Badge>
                        )}
                      </div>

                      {/* OR upload */}
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground">
                          {t("subscriber.advRouting.clone.orUpload")}
                        </Label>
                        <div className="flex items-center gap-3 flex-wrap">
                          <Input
                            type="file"
                            accept="audio/*"
                            className="max-w-xs"
                            onChange={(e) => {
                              const f = e.target.files?.[0] || null;
                              setUploadFile(f);
                              if (f) discardRecording();
                            }}
                            data-testid="input-clone-file"
                          />
                          {uploadFile && (
                            <span className="text-xs text-muted-foreground flex items-center gap-1">
                              <Upload className="h-3 w-3" />
                              {uploadFile.name}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Consent */}
                      <label className="flex items-start gap-2 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={cloneConsent}
                          onChange={(e) => setCloneConsent(e.target.checked)}
                          data-testid="checkbox-clone-consent"
                        />
                        <span className="text-xs text-muted-foreground">
                          {t("subscriber.advRouting.clone.consent")}
                        </span>
                      </label>

                      <div className="flex items-center gap-3">
                        <Button
                          type="button"
                          onClick={() => createCloneMutation.mutate()}
                          disabled={!canSubmitClone}
                          data-testid="button-clone-submit"
                        >
                          {createCloneMutation.isPending && (
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          )}
                          {createCloneMutation.isPending
                            ? t("subscriber.advRouting.clone.creating")
                            : t("subscriber.advRouting.clone.submit")}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => {
                            setCloneOpen(false);
                            discardRecording();
                            setUploadFile(null);
                          }}
                          disabled={createCloneMutation.isPending}
                          data-testid="button-clone-cancel"
                        >
                          {t("common.cancel")}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Legacy voice routing, hunt-group, and AI routing edits are not saved here. Use the Communications settings panel above for scope-aware policy requests. Voice preview, voice-clone management, and scheduled calls remain available.
              {" "}<Link href="/me/network?tab=settings" className="underline font-medium">Open integrated communications settings</Link>
            </div>

            {/* 5 — Outbound Call Scheduling */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg flex items-center gap-2">
                  <CalendarClock className="h-5 w-5 text-emerald-600" />
                  {t("subscriber.advRouting.sched.title")}
                </CardTitle>
                <CardDescription>{t("subscriber.advRouting.sched.subtitle")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>{t("subscriber.advRouting.sched.recipient")}</Label>
                    <Input
                      placeholder="+1 555 010 2030"
                      value={recipient}
                      onChange={(e) => setRecipient(e.target.value)}
                      data-testid="input-sched-recipient"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>{t("subscriber.advRouting.sched.when")}</Label>
                    <Input
                      type="datetime-local"
                      value={scheduledAt}
                      onChange={(e) => setScheduledAt(e.target.value)}
                      data-testid="input-sched-when"
                    />
                  </div>
                  <div className="space-y-2 sm:col-span-2">
                    <Label>{t("subscriber.advRouting.sched.purpose")}</Label>
                    <Textarea
                      rows={2}
                      maxLength={2000}
                      placeholder={t("subscriber.advRouting.sched.purposePlaceholder")}
                      value={purpose}
                      onChange={(e) => setPurpose(e.target.value)}
                      data-testid="input-sched-purpose"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>{t("subscriber.advRouting.sched.recurrence")}</Label>
                    <Select value={recurrence} onValueChange={setRecurrence}>
                      <SelectTrigger data-testid="select-sched-recurrence">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">
                          {t("subscriber.advRouting.sched.rec.none")}
                        </SelectItem>
                        <SelectItem value="daily">
                          {t("subscriber.advRouting.sched.rec.daily")}
                        </SelectItem>
                        <SelectItem value="weekly">
                          {t("subscriber.advRouting.sched.rec.weekly")}
                        </SelectItem>
                        <SelectItem value="monthly">
                          {t("subscriber.advRouting.sched.rec.monthly")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-end">
                    <Button
                      onClick={() => createCallMutation.mutate()}
                      disabled={
                        createCallMutation.isPending || !recipient.trim() || !scheduledAt
                      }
                      data-testid="button-schedule-call"
                    >
                      {createCallMutation.isPending ? (
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      ) : (
                        <Plus className="h-4 w-4 mr-2" />
                      )}
                      {t("subscriber.advRouting.sched.schedule")}
                    </Button>
                  </div>
                </div>

                {/* Upcoming */}
                <div>
                  <h4 className="text-sm font-semibold mb-2">
                    {t("subscriber.advRouting.sched.upcoming")}
                  </h4>
                  {callsQuery.isLoading ? (
                    <Skeleton className="h-16 w-full rounded-lg" />
                  ) : upcoming.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {t("subscriber.advRouting.sched.noUpcoming")}
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {upcoming.map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between gap-3 rounded-lg border p-3"
                          data-testid={`scheduled-call-${c.id}`}
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-medium truncate">{c.recipient}</div>
                            <div className="text-xs text-muted-foreground">
                              {new Date(c.scheduledAt as any).toLocaleString()}
                              {c.recurrence !== "none" &&
                                ` · ${t(`subscriber.advRouting.sched.rec.${c.recurrence}`)}`}
                            </div>
                            {c.purpose && (
                              <div className="text-xs text-muted-foreground truncate">
                                {c.purpose}
                              </div>
                            )}
                          </div>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => cancelCallMutation.mutate(c.id)}
                            disabled={cancelCallMutation.isPending}
                            data-testid={`button-cancel-call-${c.id}`}
                          >
                            <XCircle className="h-4 w-4 mr-1 text-red-500" />
                            {t("subscriber.advRouting.sched.cancel")}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Past / cancelled */}
                {past.length > 0 && (
                  <div>
                    <h4 className="text-sm font-semibold mb-2">
                      {t("subscriber.advRouting.sched.past")}
                    </h4>
                    <div className="space-y-2">
                      {past.slice(0, 10).map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between gap-3 rounded-lg border p-3 opacity-70"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-medium truncate">{c.recipient}</div>
                            <div className="text-xs text-muted-foreground">
                              {new Date(c.scheduledAt as any).toLocaleString()}
                            </div>
                          </div>
                          <Badge variant="outline" className="text-muted-foreground shrink-0">
                            {t(`subscriber.advRouting.sched.status.${c.status}`)}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        ) : null}
      </div>
    </SubscriberLayout>
  );
}
