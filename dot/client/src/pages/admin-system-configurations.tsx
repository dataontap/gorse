import { useRef, useState } from "react";
import { Link } from "wouter";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  Image as ImageIcon,
  Loader2,
  Moon,
  Settings,
  Sun,
  Trash2,
  Upload,
  CheckCircle2,
  EyeOff,
} from "lucide-react";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ThemeToggle } from "@/components/ThemeToggle";
import {
  SYSTEM_BRANDING_QUERY_KEY,
  SystemLogo,
  useSystemBranding,
  type SystemBrandingResponse,
  type SystemLogoAssetMeta,
} from "@/components/SystemLogo";
import type { SystemBrandingSlot } from "@shared/schema";

const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB
const ACCEPTED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);
const ACCEPT_ATTR = ".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface SlotCardProps {
  slot: SystemBrandingSlot;
  title: string;
  description: string;
  surface: "light" | "dark";
  variant: "full" | "icon";
  asset: SystemLogoAssetMeta | null;
  fallbackAsset?: SystemLogoAssetMeta | null;
}

function LogoSlotCard({
  slot,
  title,
  description,
  surface,
  variant,
  asset,
  fallbackAsset,
}: SlotCardProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { toast } = useToast();
  const [localError, setLocalError] = useState<string | null>(null);

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch(`/api/admin/system-branding/logo/${slot}`, {
        method: "PUT",
        body: formData,
        credentials: "include",
      });
      const text = await res.text();
      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // non-JSON response
      }
      if (!res.ok) {
        throw new Error(parsed?.message || parsed?.error || res.statusText || "Upload failed");
      }
      return parsed as SystemBrandingResponse;
    },
    onSuccess: (data) => {
      setLocalError(null);
      queryClient.setQueryData(SYSTEM_BRANDING_QUERY_KEY, data);
      void queryClient.invalidateQueries({ queryKey: SYSTEM_BRANDING_QUERY_KEY });
      toast({
        title: "Logo updated",
        description: `${title} is now active in the Custom theme.`,
      });
    },
    onError: (err: Error) => {
      setLocalError(err.message);
      toast({
        title: "Upload failed",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/admin/system-branding/logo/${slot}`, {
        method: "DELETE",
        credentials: "include",
      });
      const text = await res.text();
      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // non-JSON response
      }
      if (!res.ok) {
        throw new Error(parsed?.message || parsed?.error || res.statusText || "Remove failed");
      }
      return parsed as SystemBrandingResponse;
    },
    onSuccess: (data) => {
      setLocalError(null);
      queryClient.setQueryData(SYSTEM_BRANDING_QUERY_KEY, data);
      void queryClient.invalidateQueries({ queryKey: SYSTEM_BRANDING_QUERY_KEY });
      toast({
        title: "Logo removed",
        description: `${title} has been cleared.`,
      });
    },
    onError: (err: Error) => {
      setLocalError(err.message);
      toast({
        title: "Could not remove logo",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (file.type && !ACCEPTED_MIME_TYPES.has(file.type)) {
      const msg = "Unsupported format. Please upload a PNG, JPEG, WebP, or SVG image.";
      setLocalError(msg);
      toast({ title: "Invalid file type", description: msg, variant: "destructive" });
      return;
    }

    if (file.size > MAX_FILE_BYTES) {
      const msg = "Logo file must be 2 MB or smaller.";
      setLocalError(msg);
      toast({ title: "File too large", description: msg, variant: "destructive" });
      return;
    }

    setLocalError(null);
    uploadMutation.mutate(file);
  };

  const isBusy = uploadMutation.isPending || deleteMutation.isPending;
  const previewUrl = asset?.url ?? fallbackAsset?.url ?? null;
  const isUsingFallback = !asset && !!fallbackAsset;

  return (
    <Card data-testid={`card-logo-slot-${slot}`}>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="text-base flex items-center gap-2">
              {surface === "light" ? (
                <Sun className="h-4 w-4 text-amber-500" />
              ) : (
                <Moon className="h-4 w-4 text-indigo-400" />
              )}
              {title}
            </CardTitle>
            <CardDescription className="text-xs">{description}</CardDescription>
          </div>
          {asset ? (
            <Badge variant="secondary" className="shrink-0 gap-1" data-testid={`badge-status-${slot}`}>
              <CheckCircle2 className="h-3 w-3 text-emerald-600" />
              Active
            </Badge>
          ) : isUsingFallback ? (
            <Badge variant="outline" className="shrink-0 text-xs" data-testid={`badge-status-${slot}`}>
              Uses Light Logo
            </Badge>
          ) : (
            <Badge variant="outline" className="shrink-0 gap-1 text-muted-foreground" data-testid={`badge-status-${slot}`}>
              <EyeOff className="h-3 w-3" />
              Hidden
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Preview container styled for the target surface */}
        <div
          className={
            surface === "light"
              ? "rounded-lg border border-slate-200 bg-white text-slate-700 p-6 min-h-[124px] flex flex-col items-center justify-center gap-2"
              : "rounded-lg border border-slate-800 bg-slate-950 text-slate-300 p-6 min-h-[124px] flex flex-col items-center justify-center gap-2"
          }
          data-testid={`preview-surface-${slot}`}
        >
          {previewUrl ? (
            <>
              <img
                src={previewUrl}
                alt={title}
                className={
                  variant === "full"
                    ? "max-h-16 max-w-full w-auto object-contain"
                    : "h-12 w-12 object-contain"
                }
                data-testid={`preview-img-${slot}`}
              />
              {isUsingFallback && (
                <span className="text-[11px] opacity-70">
                  Uses the light mode file
                </span>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-center opacity-60">
              <ImageIcon className="h-7 w-7" />
              <span className="text-xs">No logo uploaded — hidden in Custom theme</span>
            </div>
          )}
        </div>

        {/* Metadata */}
        {asset && (
          <div className="text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2 px-0.5">
            <span className="truncate max-w-[220px]" title={asset.originalFilename}>
              {asset.originalFilename}
            </span>
            <span>
              {asset.mimeType.replace("image/", "").toUpperCase()} &middot; {formatBytes(asset.sizeBytes)}
            </span>
          </div>
        )}

        {localError && (
          <p className="text-xs text-destructive" role="alert" data-testid={`error-${slot}`}>
            {localError}
          </p>
        )}

        {/* Actions */}
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPT_ATTR}
            className="hidden"
            onChange={handleFileChange}
            data-testid={`input-file-${slot}`}
          />
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={isBusy}
            onClick={() => fileInputRef.current?.click()}
            data-testid={`button-upload-${slot}`}
          >
            {uploadMutation.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Upload className="h-4 w-4 mr-2" />
            )}
            {asset ? "Replace" : "Upload Logo"}
          </Button>
          {asset && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isBusy}
              onClick={() => {
                if (window.confirm(`Remove ${title} from the Custom theme?${surface === "dark" && fallbackAsset ? " Dark mode will use the light mode file." : ""}`)) deleteMutation.mutate();
              }}
              data-testid={`button-remove-${slot}`}
            >
              {deleteMutation.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4 mr-2" />
              )}
              Remove
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminSystemConfigurations() {
  const { data, isLoading, isError, refetch } = useSystemBranding();
  const logos = data?.logos ?? {
    fullLight: null,
    fullDark: null,
    iconLight: null,
    iconDark: null,
  };

  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background/30 pb-12">
      <header className="sticky top-0 z-40 w-full border-b bg-background/80 backdrop-blur-md">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link href="/admin">
              <Button variant="ghost" size="sm" className="gap-1.5" data-testid="button-back-admin">
                <ArrowLeft className="h-4 w-4" />
                Admin
              </Button>
            </Link>
            <SystemLogo variant="icon" className="h-6 w-6" data-testid="sysconfig-header-logo" />
            <div className="min-w-0">
              <h1 className="text-sm leading-tight sm:text-base font-semibold flex items-center gap-2">
                <Settings className="h-4 w-4 text-muted-foreground shrink-0" />
                System Configurations
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="hidden sm:inline-flex">
              Owner Only
            </Badge>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-8 max-w-5xl space-y-8">
        <div className="space-y-2">
          <h2 className="text-2xl font-bold tracking-tight">Custom Theme System Logos</h2>
          <p className="text-sm text-muted-foreground max-w-3xl">
            New installations start without logos. The <strong>Custom</strong> theme uses the files below
            on Home, Admin and the subscriber portal. Dark mode uses the light file unless you upload a separate
            version. Removing both versions hides that logo. Brand and Other themes are unchanged.
          </p>
          <p className="text-xs text-muted-foreground">
            Accepted formats: PNG, JPEG, WebP, or SVG (max 2 MB per file). Changes apply immediately and persist across
            restarts and deploys.
          </p>
        </div>

        {isError ? (
          <div role="alert" className="space-y-3">
            <p>We couldn’t load the current logos.</p>
            <Button variant="outline" onClick={() => void refetch()}>Try again</Button>
          </div>
        ) : isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-8">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading system logo configuration...
          </div>
        ) : (
          <>
            <section className="space-y-4">
              <div>
                <h3 className="text-lg font-semibold">Full Logo</h3>
                <p className="text-xs text-muted-foreground">
                  Displayed in the main header on /home when the Custom theme is active.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <LogoSlotCard
                  slot="full_light"
                  title="Full Logo — Light Mode"
                  description="Primary full logo used in light mode (and dark mode unless a dark variant is uploaded)."
                  surface="light"
                  variant="full"
                  asset={logos.fullLight}
                />
                <LogoSlotCard
                  slot="full_dark"
                  title="Full Logo — Dark Mode (Optional)"
                  description="Optional dark-mode variant displayed on dark backgrounds."
                  surface="dark"
                  variant="full"
                  asset={logos.fullDark}
                  fallbackAsset={logos.fullLight}
                />
              </div>
            </section>

            <section className="space-y-4">
              <div>
                <h3 className="text-lg font-semibold">Logo Icon</h3>
                <p className="text-xs text-muted-foreground">
                  Compact mark displayed on the /admin header, /me sidebar and mobile top bar, and the /home Admin button.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <LogoSlotCard
                  slot="icon_light"
                  title="Logo Icon — Light Mode"
                  description="Primary compact icon used in light mode (and dark mode unless a dark variant is uploaded)."
                  surface="light"
                  variant="icon"
                  asset={logos.iconLight}
                />
                <LogoSlotCard
                  slot="icon_dark"
                  title="Logo Icon — Dark Mode (Optional)"
                  description="Optional dark-mode icon variant displayed on dark backgrounds."
                  surface="dark"
                  variant="icon"
                  asset={logos.iconDark}
                  fallbackAsset={logos.iconLight}
                />
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
