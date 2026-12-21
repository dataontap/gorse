import { useState, useRef, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeft, Send, Wand2, Music, Video as VideoIcon, Trash2, CheckCircle2, XCircle, Clock, Globe, Presentation, Layers, Image as ImageIcon, RefreshCw, Sparkles } from "lucide-react";
import type { MediaAsset, MediaAssetType } from "@shared/schema";
import { useTheme } from "@/components/ThemeProvider";
import { useLanguage } from "@/components/LanguageProvider";

type ChatMessage = { role: "user" | "assistant"; content: string };

const DISPLAY_ORDER: MediaAssetType[] = ["image", "presentation", "flashcards", "audio", "video"];

const TYPE_META: Record<MediaAssetType, { label: string; icon: any; placeholder: string }> = {
  audio: { label: "Audio", icon: Music, placeholder: "Describe the audio you want to create..." },
  video: { label: "Video", icon: VideoIcon, placeholder: "Describe the video you want to create..." },
  presentation: { label: "Slides", icon: Presentation, placeholder: "Describe the slide deck you want to create..." },
  flashcards: { label: "Flashcards", icon: Layers, placeholder: "Describe the flashcard set you want to create..." },
  image: { label: "Image", icon: ImageIcon, placeholder: "Describe the image you want to create..." },
};

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { color: string; icon: any }> = {
    generating: { color: "bg-blue-100 text-blue-800", icon: Clock },
    ready: { color: "bg-green-100 text-green-800", icon: CheckCircle2 },
    failed: { color: "bg-red-100 text-red-800", icon: XCircle },
    expired: { color: "bg-gray-100 text-gray-700", icon: Clock },
  };
  const { color, icon: Icon } = map[status] || map.generating;
  return (
    <Badge className={color} data-testid={`status-${status}`}>
      <Icon className="w-3 h-3 mr-1" /> {status}
    </Badge>
  );
}

interface ScriptShot {
  shot?: number;
  visual?: string;
  voiceover?: string;
}

function ScriptPlaceholder({ asset }: { asset: MediaAsset }) {
  const params = (asset.generationParams ?? {}) as { script?: unknown; shotList?: unknown };
  const script = typeof params.script === "string" ? params.script : null;
  const shotList = Array.isArray(params.shotList) ? (params.shotList as ScriptShot[]) : null;
  const isGenerating = asset.status === "generating";
  return (
    <div className="mt-2 space-y-2" data-testid={`script-placeholder-${asset.id}`}>
      <div className="flex items-center gap-2">
        <Badge variant="secondary" className="text-xs" data-testid={`status-badge-${asset.id}`}>
          {isGenerating ? "Rendering" : "Script ready"}
        </Badge>
        <span className="text-xs text-muted-foreground">
          {isGenerating ? "Generating media — this may take a moment" : "Media render pending"}
        </span>
      </div>
      {asset.thumbnailKey && (
        <img
          src={`/api/media/${asset.id}/thumbnail`}
          alt={`${asset.title} placeholder`}
          className="w-full rounded border"
          data-testid={`placeholder-${asset.id}`}
        />
      )}
      {shotList ? (
        <ol className="text-xs space-y-1 list-decimal list-inside max-h-56 overflow-auto pr-2 bg-muted/40 p-2 rounded">
          {shotList.map((s, i) => (
            <li key={i}>
              <span className="font-medium">{s.visual ?? `Shot ${s.shot ?? i + 1}`}:</span>{" "}
              <span className="text-muted-foreground">{s.voiceover}</span>
            </li>
          ))}
        </ol>
      ) : script ? (
        <pre className="text-xs whitespace-pre-wrap bg-muted/40 p-2 rounded max-h-56 overflow-auto">{script}</pre>
      ) : (
        <p className="text-xs text-muted-foreground">Script not yet attached.</p>
      )}
    </div>
  );
}

function MediaPreview({ asset }: { asset: MediaAsset }) {
  if (
    (asset.status === "generating" || asset.status === "failed") &&
    (asset.mediaType === "audio" || asset.mediaType === "video")
  ) {
    return <ScriptPlaceholder asset={asset} />;
  }
  if (asset.status !== "ready") return null;
  const url = `/api/media/${asset.id}/file`;
  if (asset.mediaType === "audio") {
    if (!asset.storageKey) return <ScriptPlaceholder asset={asset} />;
    return <audio controls src={url} className="w-full mt-2" data-testid={`audio-${asset.id}`} />;
  }
  if (asset.mediaType === "video") {
    if (!asset.storageKey) return <ScriptPlaceholder asset={asset} />;
    const poster = asset.thumbnailKey ? `/api/media/${asset.id}/thumbnail` : undefined;
    return <video controls src={url} poster={poster} className="w-full mt-2 rounded" data-testid={`video-${asset.id}`} />;
  }
  if (!asset.storageKey) return null;
  if (asset.mediaType === "image") {
    return <img src={url} alt={asset.title} className="w-full mt-2 rounded" data-testid={`image-${asset.id}`} />;
  }
  if (asset.mediaType === "presentation") {
    return <PresentationPreview asset={asset} />;
  }
  if (asset.mediaType === "flashcards") {
    return <FlashcardsPreview asset={asset} />;
  }
  return null;
}

function useJsonAsset(asset: MediaAsset) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/media/${asset.id}/file`, { credentials: "include" })
      .then((r) => r.ok ? r.json() : Promise.reject(new Error("Failed to load")))
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [asset.id]);
  return { data, error };
}

function PresentationPreview({ asset }: { asset: MediaAsset }) {
  const { data, error } = useJsonAsset(asset);
  if (error) return <p className="text-xs text-red-600 mt-2">{error}</p>;
  if (!data) return <p className="text-xs text-muted-foreground mt-2">Loading slides...</p>;
  const slides: Array<{ title: string; bullets: string[] }> = data.slides || [];
  return (
    <div className="mt-2 space-y-2 max-h-72 overflow-y-auto" data-testid={`presentation-${asset.id}`}>
      {slides.map((s, i) => (
        <div key={i} className="border rounded-md p-2 bg-background">
          <p className="text-xs font-semibold mb-1">{i + 1}. {s.title}</p>
          {Array.isArray(s.bullets) && (
            <ul className="text-xs list-disc list-inside text-muted-foreground space-y-0.5">
              {s.bullets.map((b, j) => <li key={j}>{b}</li>)}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function FlashcardsPreview({ asset }: { asset: MediaAsset }) {
  const { data, error } = useJsonAsset(asset);
  const [flipped, setFlipped] = useState<Record<number, boolean>>({});
  if (error) return <p className="text-xs text-red-600 mt-2">{error}</p>;
  if (!data) return <p className="text-xs text-muted-foreground mt-2">Loading cards...</p>;
  const cards: Array<{ front: string; back: string }> = data.cards || [];
  return (
    <div className="mt-2 grid grid-cols-2 gap-2 max-h-72 overflow-y-auto" data-testid={`flashcards-${asset.id}`}>
      {cards.map((c, i) => (
        <button
          key={i}
          type="button"
          onClick={() => setFlipped((f) => ({ ...f, [i]: !f[i] }))}
          className="border rounded-md p-2 text-xs text-left bg-background hover:bg-muted transition min-h-[60px]"
          data-testid={`card-${asset.id}-${i}`}
        >
          <span className="block text-[10px] uppercase text-muted-foreground mb-0.5">{flipped[i] ? "Back" : "Front"}</span>
          {flipped[i] ? c.back : c.front}
        </button>
      ))}
    </div>
  );
}

export default function AdminMediaContent() {
  const { toast } = useToast();
  const { brandTheme } = useTheme();
  const { t, language } = useLanguage();
  const [mediaType, setMediaType] = useState<MediaAssetType>("image");
  const [conversation, setConversation] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [readyPrompt, setReadyPrompt] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [voiceName, setVoiceName] = useState("Kore");
  const [aspectRatio, setAspectRatio] = useState("16:9");
  const [imageAspect, setImageAspect] = useState("1:1");
  const [slideCount, setSlideCount] = useState(6);
  const [cardCount, setCardCount] = useState(10);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation]);

  const { data: assets = [], isLoading } = useQuery<MediaAsset[]>({
    queryKey: ["/api/admin/media-content"],
    refetchInterval: 5000,
  });

  const chatMutation = useMutation({
    mutationFn: async (msg: string) => {
      const next: ChatMessage[] = [...conversation, { role: "user", content: msg }];
      setConversation(next);
      const res = await apiRequest("POST", "/api/admin/media-content/chat", {
        mediaType,
        conversation: next,
        brandTheme,
        language,
      });
      return res.json();
    },
    onSuccess: (data: { message: string; readyPrompt?: string }) => {
      setConversation((prev) => [...prev, { role: "assistant", content: data.message }]);
      if (data.readyPrompt) {
        setReadyPrompt(data.readyPrompt);
        if (!title) setTitle(data.readyPrompt.slice(0, 60));
      }
    },
    onError: (e: Error) => toast({ title: "Chat failed", description: e.message, variant: "destructive" }),
  });

  const generateMutation = useMutation({
    mutationFn: async () => {
      let generationParams: Record<string, any> = {};
      if (mediaType === "audio") generationParams = { voiceName };
      else if (mediaType === "video") generationParams = { aspectRatio };
      else if (mediaType === "image") generationParams = { aspectRatio: imageAspect };
      else if (mediaType === "presentation") generationParams = { slideCount };
      else if (mediaType === "flashcards") generationParams = { cardCount };
      const res = await apiRequest("POST", "/api/admin/media-content/generate", {
        title,
        description,
        prompt: readyPrompt || chatInput,
        mediaType,
        generationParams,
        brandTheme,
        language,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Generation started", description: "Asset will appear below when ready." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/media-content"] });
      setConversation([]);
      setReadyPrompt(null);
      setTitle("");
      setDescription("");
      setChatInput("");
    },
    onError: (e: Error) => toast({ title: "Generation failed", description: e.message, variant: "destructive" }),
  });

  const publishMutation = useMutation({
    mutationFn: async ({ id, publish }: { id: string; publish: boolean }) => {
      const res = await apiRequest("POST", `/api/admin/media-content/${id}/${publish ? "publish" : "unpublish"}`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/media-content"] });
      toast({ title: "Updated" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const retryMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/admin/media-content/${id}/retry`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/media-content"] });
      toast({ title: "Retry started", description: "Generation is running again." });
    },
    onError: (e: Error) => toast({ title: "Retry failed", description: e.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/admin/media-content/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/media-content"] });
      toast({ title: "Deleted" });
    },
    onError: (e: Error) => toast({ title: "Delete failed", description: e.message, variant: "destructive" }),
  });

  const handleSendChat = () => {
    const msg = chatInput.trim();
    if (!msg) return;
    setChatInput("");
    chatMutation.mutate(msg);
  };

  return (
    <div className="container mx-auto p-6 max-w-7xl">
      <div className="flex items-center gap-3 mb-6">
        <Link href="/admin">
          <Button variant="ghost" size="sm" data-testid="button-back">
            <ArrowLeft className="w-4 h-4 mr-1" /> Back
          </Button>
        </Link>
        <h1 className="text-2xl font-bold">Media & Content Studio</h1>
        {brandTheme === "oxion" && (
          <Badge
            variant="outline"
            className="gap-1 border-primary/40 text-primary"
            data-testid="badge-roam-brand-finish"
          >
            <Sparkles className="h-3 w-3" />
            {t("ethos.brandFinishBadge")}
          </Badge>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Wand2 className="w-5 h-5" /> Create New Asset
            </CardTitle>
            <CardDescription>
              Chat with the AI to refine your prompt, then generate the asset.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Tabs value={mediaType} onValueChange={(v) => { setMediaType(v as MediaAssetType); setConversation([]); setReadyPrompt(null); }}>
              <TabsList className="grid grid-cols-5 w-full">
                {DISPLAY_ORDER.map((t) => {
                  const Icon = TYPE_META[t].icon;
                  return (
                    <TabsTrigger key={t} value={t} data-testid={`tab-${t}`}>
                      <Icon className="w-4 h-4 mr-1" /> {TYPE_META[t].label}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
              <TabsContent value={mediaType} className="space-y-3 mt-3">
                <div className="border rounded-md h-72 overflow-y-auto p-3 bg-muted/30">
                  {conversation.length === 0 && (
                    <p className="text-sm text-muted-foreground">
                      Start by describing what you want. The AI will ask clarifying questions.
                    </p>
                  )}
                  {conversation.map((m, i) => (
                    <div key={i} className={`mb-2 ${m.role === "user" ? "text-right" : "text-left"}`}>
                      <span className={`inline-block px-3 py-2 rounded-lg text-sm ${m.role === "user" ? "bg-primary text-primary-foreground" : "bg-background border"}`} data-testid={`chat-msg-${i}`}>
                        {m.content}
                      </span>
                    </div>
                  ))}
                  {chatMutation.isPending && <p className="text-xs text-muted-foreground">Thinking...</p>}
                  <div ref={chatEndRef} />
                </div>
                <div className="flex gap-2">
                  <Input
                    placeholder={TYPE_META[mediaType].placeholder}
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), handleSendChat())}
                    disabled={chatMutation.isPending}
                    data-testid="input-chat"
                  />
                  <Button onClick={handleSendChat} disabled={chatMutation.isPending || !chatInput.trim()} data-testid="button-send-chat">
                    <Send className="w-4 h-4" />
                  </Button>
                </div>

                {readyPrompt && (
                  <div className="border rounded-md p-3 bg-green-50 dark:bg-green-950/20 space-y-3">
                    <p className="text-sm font-medium text-green-900 dark:text-green-200">Prompt ready:</p>
                    <p className="text-xs text-muted-foreground whitespace-pre-wrap">{readyPrompt}</p>
                    <div className="grid grid-cols-1 gap-2">
                      <div>
                        <Label htmlFor="title">Title</Label>
                        <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} data-testid="input-title" />
                      </div>
                      <div>
                        <Label htmlFor="desc">Description (optional)</Label>
                        <Textarea id="desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} data-testid="input-description" />
                      </div>
                      {mediaType === "audio" && (
                        <div>
                          <Label>Voice</Label>
                          <Select value={voiceName} onValueChange={setVoiceName}>
                            <SelectTrigger data-testid="select-voice"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="Kore">Kore</SelectItem>
                              <SelectItem value="Puck">Puck</SelectItem>
                              <SelectItem value="Charon">Charon</SelectItem>
                              <SelectItem value="Fenrir">Fenrir</SelectItem>
                              <SelectItem value="Aoede">Aoede</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                      {mediaType === "video" && (
                        <div>
                          <Label>Aspect Ratio</Label>
                          <Select value={aspectRatio} onValueChange={setAspectRatio}>
                            <SelectTrigger data-testid="select-aspect"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="16:9">16:9 (Landscape)</SelectItem>
                              <SelectItem value="9:16">9:16 (Portrait)</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                      {mediaType === "image" && (
                        <div>
                          <Label>Aspect Ratio</Label>
                          <Select value={imageAspect} onValueChange={setImageAspect}>
                            <SelectTrigger data-testid="select-image-aspect"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="1:1">1:1 (Square)</SelectItem>
                              <SelectItem value="16:9">16:9 (Landscape)</SelectItem>
                              <SelectItem value="9:16">9:16 (Portrait)</SelectItem>
                              <SelectItem value="4:3">4:3</SelectItem>
                              <SelectItem value="3:4">3:4</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                      {mediaType === "presentation" && (
                        <div>
                          <Label htmlFor="slide-count">Number of Slides</Label>
                          <Input
                            id="slide-count"
                            type="number"
                            min={3}
                            max={20}
                            value={slideCount}
                            onChange={(e) => setSlideCount(Number(e.target.value) || 6)}
                            data-testid="input-slide-count"
                          />
                        </div>
                      )}
                      {mediaType === "flashcards" && (
                        <div>
                          <Label htmlFor="card-count">Number of Cards</Label>
                          <Input
                            id="card-count"
                            type="number"
                            min={3}
                            max={50}
                            value={cardCount}
                            onChange={(e) => setCardCount(Number(e.target.value) || 10)}
                            data-testid="input-card-count"
                          />
                        </div>
                      )}
                    </div>
                    <Button
                      className="w-full"
                      onClick={() => generateMutation.mutate()}
                      disabled={generateMutation.isPending || !title.trim()}
                      data-testid="button-generate"
                    >
                      {generateMutation.isPending ? "Starting..." : `Generate ${TYPE_META[mediaType].label}`}
                    </Button>
                  </div>
                )}
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Library</CardTitle>
            <CardDescription>All media assets. Generated assets auto-expire after 30 days; seeded assets have no expiry.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 max-h-[700px] overflow-y-auto">
            {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
            {!isLoading && assets.length === 0 && (
              <p className="text-sm text-muted-foreground">No assets yet. Create one on the left.</p>
            )}
            {assets.map((asset) => {
              const Icon = TYPE_META[asset.mediaType as MediaAssetType]?.icon || Music;
              const expiresIn = asset.expiresAt
                ? Math.max(0, Math.ceil((new Date(asset.expiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
                : null;
              return (
                <div key={asset.id} className="border rounded-md p-3 space-y-2" data-testid={`asset-${asset.id}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <Icon className="w-4 h-4" />
                        <h3 className="font-medium text-sm" data-testid={`title-${asset.id}`}>{asset.title}</h3>
                      </div>
                      {asset.description && <p className="text-xs text-muted-foreground mt-1">{asset.description}</p>}
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusBadge status={asset.status} />
                      {asset.isPublished && (
                        <Badge variant="outline" className="text-xs"><Globe className="w-3 h-3 mr-1" /> Published</Badge>
                      )}
                    </div>
                  </div>
                  {asset.errorMessage && (
                    <div className="bg-red-50 p-2 rounded space-y-2">
                      <p className="text-xs text-red-600">{asset.errorMessage}</p>
                      {asset.status === "failed" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => retryMutation.mutate(asset.id)}
                          disabled={retryMutation.isPending}
                          data-testid={`button-retry-${asset.id}`}
                        >
                          <RefreshCw className="w-3 h-3 mr-1" />
                          {retryMutation.isPending && retryMutation.variables === asset.id ? "Retrying..." : "Retry"}
                        </Button>
                      )}
                    </div>
                  )}
                  <MediaPreview asset={asset} />
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>{expiresIn === null ? "No expiry" : `Expires in ${expiresIn}d`}</span>
                    <div className="flex gap-1">
                      {asset.status === "ready" && (
                        <Button
                          size="sm"
                          variant={asset.isPublished ? "outline" : "default"}
                          onClick={() => publishMutation.mutate({ id: asset.id, publish: !asset.isPublished })}
                          disabled={publishMutation.isPending}
                          data-testid={`button-publish-${asset.id}`}
                        >
                          {asset.isPublished ? "Unpublish" : "Publish"}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => { if (confirm("Delete asset?")) deleteMutation.mutate(asset.id); }}
                        data-testid={`button-delete-${asset.id}`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
