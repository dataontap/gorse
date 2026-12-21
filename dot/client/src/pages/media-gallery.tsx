import { useEffect, useRef, useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { Loader2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Music, Video as VideoIcon, ArrowLeft, Search, Presentation, Layers, Image as ImageIcon, Download } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { MediaAsset, MediaAssetType } from "@shared/schema";
import { MEDIA_ASSET_TYPES } from "@shared/schema";

function extensionForAsset(asset: MediaAsset): string {
  const mime = (asset.mimeType || "").toLowerCase();
  switch (asset.mediaType) {
    case "video":
      if (mime.includes("webm")) return "webm";
      if (mime.includes("quicktime")) return "mov";
      return "mp4";
    case "audio":
      if (mime.includes("wav")) return "wav";
      if (mime.includes("ogg")) return "ogg";
      return "mp3";
    case "image":
      if (mime.includes("png")) return "png";
      if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
      if (mime.includes("webp")) return "webp";
      if (mime.includes("gif")) return "gif";
      return (asset.storageKey?.split(".").pop() || "png").toLowerCase();
    case "presentation":
    case "flashcards":
      return "json";
    default:
      return "bin";
  }
}

function safeFilename(asset: MediaAsset): string {
  const stem = (asset.title || "asset")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "asset";
  return `${stem}.${extensionForAsset(asset)}`;
}

function DownloadButton({ asset }: { asset: MediaAsset }) {
  const { toast } = useToast();
  const [isDownloading, setIsDownloading] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const disabled = asset.status === "generating" || !asset.storageKey;
  const tooltip = asset.status === "generating"
    ? "Still generating — download will be available when ready"
    : !asset.storageKey
      ? "No file is available to download yet"
      : "Download to your device";

  const handleDownload = async () => {
    if (disabled || isDownloading) return;
    const filename = safeFilename(asset);
    const url = `/api/media/${asset.id}/file?download=1`;
    setIsDownloading(true);
    const prepToast = toast({
      title: "Preparing your download…",
      description: asset.title,
    });
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      prepToast.dismiss();
      toast({
        title: "Download started",
        description: `Saving “${asset.title}” to your device.`,
      });
    } catch (err) {
      prepToast.dismiss();
      toast({
        title: "Download failed",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      if (mountedRef.current) {
        setTimeout(() => {
          if (mountedRef.current) setIsDownloading(false);
        }, 600);
      }
    }
  };

  const button = (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled || isDownloading}
      onClick={handleDownload}
      data-testid={`download-${asset.id}`}
      aria-label={`Download ${asset.title}`}
    >
      {isDownloading ? (
        <><Loader2 className="w-4 h-4 mr-1 animate-spin" /> Preparing…</>
      ) : (
        <><Download className="w-4 h-4 mr-1" /> Download</>
      )}
    </Button>
  );
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={disabled ? 0 : -1}>{button}</span>
        </TooltipTrigger>
        <TooltipContent>{isDownloading ? "Preparing your download…" : tooltip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

const TYPE_META: Record<string, { label: string; icon: any }> = {
  audio: { label: "Audio", icon: Music },
  video: { label: "Video", icon: VideoIcon },
  presentation: { label: "Slides", icon: Presentation },
  flashcards: { label: "Flashcards", icon: Layers },
  image: { label: "Image", icon: ImageIcon },
};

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

function PresentationView({ asset }: { asset: MediaAsset }) {
  const { data, error } = useJsonAsset(asset);
  const [index, setIndex] = useState(0);
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading slides...</p>;
  const slides: Array<{ title: string; bullets: string[] }> = data.slides || [];
  if (slides.length === 0) return <p className="text-sm text-muted-foreground">No slides.</p>;
  const slide = slides[Math.min(index, slides.length - 1)];
  return (
    <div className="space-y-3" data-testid={`presentation-${asset.id}`}>
      <div className="border rounded-md p-4 bg-background min-h-[180px]">
        <h3 className="font-semibold text-base mb-2">{slide.title}</h3>
        {Array.isArray(slide.bullets) && (
          <ul className="text-sm list-disc list-inside text-muted-foreground space-y-1">
            {slide.bullets.map((b, j) => <li key={j}>{b}</li>)}
          </ul>
        )}
      </div>
      <div className="flex items-center justify-between text-xs">
        <Button size="sm" variant="outline" disabled={index === 0} onClick={() => setIndex((i) => Math.max(0, i - 1))} data-testid={`slide-prev-${asset.id}`}>Prev</Button>
        <span className="text-muted-foreground">{index + 1} / {slides.length}</span>
        <Button size="sm" variant="outline" disabled={index === slides.length - 1} onClick={() => setIndex((i) => Math.min(slides.length - 1, i + 1))} data-testid={`slide-next-${asset.id}`}>Next</Button>
      </div>
    </div>
  );
}

function FlashcardsView({ asset }: { asset: MediaAsset }) {
  const { data, error } = useJsonAsset(asset);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading cards...</p>;
  const cards: Array<{ front: string; back: string }> = data.cards || [];
  if (cards.length === 0) return <p className="text-sm text-muted-foreground">No cards.</p>;
  const card = cards[Math.min(index, cards.length - 1)];
  return (
    <div className="space-y-3" data-testid={`flashcards-${asset.id}`}>
      <button
        type="button"
        onClick={() => setFlipped((f) => !f)}
        className="w-full border rounded-md p-6 bg-background min-h-[140px] text-left hover:bg-muted transition"
        data-testid={`flashcard-${asset.id}`}
      >
        <span className="block text-[10px] uppercase text-muted-foreground mb-2">{flipped ? "Back" : "Front"}</span>
        <span className="text-sm">{flipped ? card.back : card.front}</span>
      </button>
      <div className="flex items-center justify-between text-xs">
        <Button size="sm" variant="outline" disabled={index === 0} onClick={() => { setIndex((i) => Math.max(0, i - 1)); setFlipped(false); }} data-testid={`card-prev-${asset.id}`}>Prev</Button>
        <span className="text-muted-foreground">{index + 1} / {cards.length}</span>
        <Button size="sm" variant="outline" disabled={index === cards.length - 1} onClick={() => { setIndex((i) => Math.min(cards.length - 1, i + 1)); setFlipped(false); }} data-testid={`card-next-${asset.id}`}>Next</Button>
      </div>
    </div>
  );
}

interface ScriptShot {
  shot?: number;
  visual?: string;
  voiceover?: string;
}

function readScriptParams(asset: MediaAsset): { script: string | null; shotList: ScriptShot[] | null } {
  const params = (asset.generationParams ?? {}) as { script?: unknown; shotList?: unknown };
  const script = typeof params.script === "string" ? params.script : null;
  const shotList = Array.isArray(params.shotList) ? (params.shotList as ScriptShot[]) : null;
  return { script, shotList };
}

function ScriptPreview({ asset }: { asset: MediaAsset }) {
  const { script, shotList } = readScriptParams(asset);
  const isGenerating = asset.status === "generating";
  return (
    <div className="space-y-3" data-testid={`script-preview-${asset.id}`}>
      <div className="flex items-center gap-2">
        <Badge variant="secondary" data-testid={`status-badge-${asset.id}`}>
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
        <ol className="text-sm space-y-2 list-decimal list-inside max-h-72 overflow-auto pr-2">
          {shotList.map((s, i) => (
            <li key={i}>
              <span className="font-medium">{s.visual ?? `Shot ${s.shot ?? i + 1}`}:</span>{" "}
              <span className="text-muted-foreground">{s.voiceover}</span>
            </li>
          ))}
        </ol>
      ) : script ? (
        <pre className="text-xs whitespace-pre-wrap bg-muted/40 p-3 rounded max-h-72 overflow-auto">{script}</pre>
      ) : (
        <p className="text-xs text-muted-foreground">Script not yet attached.</p>
      )}
    </div>
  );
}

function MediaPlayer({ asset }: { asset: MediaAsset }) {
  const url = `/api/media/${asset.id}/file`;
  if (asset.mediaType === "audio") {
    if (asset.status === "generating" || !asset.storageKey) return <ScriptPreview asset={asset} />;
    return <audio controls src={url} className="w-full" data-testid={`audio-${asset.id}`} />;
  }
  if (asset.mediaType === "video") {
    if (asset.status === "generating" || !asset.storageKey) return <ScriptPreview asset={asset} />;
    const poster = asset.thumbnailKey ? `/api/media/${asset.id}/thumbnail` : undefined;
    return <video controls src={url} poster={poster} preload="metadata" className="w-full rounded" data-testid={`video-${asset.id}`} />;
  }
  if (asset.mediaType === "image") {
    return <img src={url} alt={asset.title} className="w-full rounded" data-testid={`image-${asset.id}`} />;
  }
  if (asset.mediaType === "presentation") {
    return <PresentationView asset={asset} />;
  }
  if (asset.mediaType === "flashcards") {
    return <FlashcardsView asset={asset} />;
  }
  return null;
}

export default function MediaGallery() {
  const [filter, setFilter] = useState<"all" | MediaAssetType>("all");
  const [search, setSearch] = useState("");

  const params = new URLSearchParams();
  if (filter !== "all") params.set("mediaType", filter);
  if (search) params.set("search", search);
  const qs = params.toString();

  const { data: assets = [], isLoading } = useQuery<MediaAsset[]>({
    queryKey: ["/api/media", qs],
    queryFn: async () => {
      const res = await fetch(`/api/media${qs ? `?${qs}` : ""}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load");
      return res.json();
    },
  });

  return (
    <div className="container mx-auto p-6 max-w-6xl">
      <div className="flex items-center gap-3 mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm" data-testid="button-back">
            <ArrowLeft className="w-4 h-4 mr-1" /> Home
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold">Media Gallery</h1>
          <p className="text-sm text-muted-foreground">Browse and download published media</p>
        </div>
      </div>

      <div className="flex flex-col md:flex-row gap-3 mb-6">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            placeholder="Search by title..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
            data-testid="input-search"
          />
        </div>
        <Tabs value={filter} onValueChange={(v) => setFilter(v as any)}>
          <TabsList>
            <TabsTrigger value="all" data-testid="filter-all">All</TabsTrigger>
            {MEDIA_ASSET_TYPES.map((t) => {
              const Icon = TYPE_META[t].icon;
              return (
                <TabsTrigger key={t} value={t} data-testid={`filter-${t}`}>
                  <Icon className="w-4 h-4 mr-1" /> {TYPE_META[t].label}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>
      </div>

      {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
      {!isLoading && assets.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            No published media yet. Check back soon!
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {assets.map((asset) => {
          const Icon = TYPE_META[asset.mediaType]?.icon || Music;
          return (
            <Card key={asset.id} data-testid={`asset-${asset.id}`}>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Icon className="w-4 h-4" /> {asset.title}
                  </CardTitle>
                  <Badge variant="outline">{TYPE_META[asset.mediaType]?.label}</Badge>
                </div>
                {asset.description && <CardDescription>{asset.description}</CardDescription>}
              </CardHeader>
              <CardContent className="space-y-3">
                <MediaPlayer asset={asset} />
                <div className="flex justify-end pt-1 border-t">
                  <DownloadButton asset={asset} />
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
