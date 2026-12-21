import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Eye, X, Loader2, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/components/LanguageProvider";
import { HiddenCapabilitiesDialog } from "@/components/HiddenCapabilitiesDialog";
import { usePortalContext, isPortalPreviewSession, portalReturnPath, broadcastPortalSession } from "@/hooks/use-portal";

interface AuthUser {
  id: string;
  role: string;
  realRole?: string | null;
  viewAsRole?: "agent" | "user" | "tester" | "partner" | "curp" | "admin" | null;
}

export function RoleViewBanner() {
  const { toast } = useToast();
  const { t } = useLanguage();
  const [, setLocation] = useLocation();
  const [showHiddenCapabilities, setShowHiddenCapabilities] = useState(false);
  const [minimized, setMinimized] = useState(true);
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const [bannerHeight, setBannerHeight] = useState(0);
  const { data: user } = useQuery<AuthUser>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });

  const viewAsRole = user?.viewAsRole ?? null;
  const portal = usePortalContext(!!user && viewAsRole === "user");
  const portalPreview = portal.data?.preview === true || (!!viewAsRole && isPortalPreviewSession());
  const ownerPreview = portalPreview && user?.realRole === "owner";

  useEffect(() => {
    if (!viewAsRole && showHiddenCapabilities) {
      setShowHiddenCapabilities(false);
    }
  }, [viewAsRole, showHiddenCapabilities]);

  // Each preview session starts COLLAPSED (small Eye button) so the banner
  // doesn't cover the page — especially on mobile. The Eye button expands it.
  useEffect(() => {
    if (viewAsRole) setMinimized(true);
  }, [viewAsRole]);

  // Publish the banner's current height as a CSS variable so layouts with
  // sticky headers / fixed drawers can position themselves below it.
  const bannerVisible = !!viewAsRole && (!minimized || portalPreview);
  useEffect(() => {
    const root = document.documentElement;
    if (!bannerVisible) {
      root.style.setProperty("--role-banner-offset", "0px");
      setBannerHeight(0);
      return;
    }
    const el = bannerRef.current;
    if (!el) return;
    const update = () => {
      const h = el.offsetHeight;
      setBannerHeight(h);
      root.style.setProperty("--role-banner-offset", `${h}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.setProperty("--role-banner-offset", "0px");
    };
  }, [bannerVisible]);

  const exitMutation = useMutation({
    mutationFn: () => apiRequest("DELETE", "/api/auth/role-view"),
    onSuccess: async () => {
      if (portalPreview) {
        const path = portalReturnPath();
        broadcastPortalSession("exit");
        queryClient.clear();
        window.location.assign(path);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] }, { throwOnError: true });
      await queryClient.invalidateQueries();
      toast({ title: "Exited role view" });
      // Return the staff member to their Home (they may be deep inside the
      // /partner or /me experience that they can no longer see as themselves).
      setLocation("/");
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to exit role view",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  if (!user || !user.viewAsRole) {
    return null;
  }

  const label =
    user.viewAsRole === "admin"
      ? "Admin"
      : user.viewAsRole === "agent"
      ? "Agent"
      : user.viewAsRole === "tester"
        ? "Tester"
        : user.viewAsRole === "partner"
          ? "Partner"
          : user.viewAsRole === "curp"
            ? "CURP Self-Service"
            : "User";

  if (minimized && !portalPreview) {
    return (
      <>
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="fixed bottom-6 left-6 z-[1100] flex items-center justify-center rounded-full bg-amber-500 text-amber-950 dark:bg-amber-600 dark:text-amber-50 border border-amber-700/40 shadow-lg p-2.5 hover:bg-amber-400 dark:hover:bg-amber-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-900/40"
          data-testid="button-restore-role-banner"
          aria-label={`Show role preview banner — previewing as ${label}`}
          title={`${label} preview`}
        >
          <Eye className="h-4 w-4 shrink-0" />
        </button>
        <HiddenCapabilitiesDialog
          open={showHiddenCapabilities}
          onOpenChange={setShowHiddenCapabilities}
          role={user.viewAsRole}
        />
      </>
    );
  }

  return (
    <>
      {/* Spacer keeps page content below the fixed banner */}
      <div style={{ height: bannerHeight }} aria-hidden="true" />
      <div
        ref={bannerRef}
        className="fixed top-0 left-0 right-0 z-[1100] w-full bg-amber-500/95 text-amber-950 dark:bg-amber-600 dark:text-amber-50 border-b border-amber-700/40 shadow-sm"
        data-testid="banner-role-view"
      >
        <div className="container mx-auto px-4 py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Eye className="h-4 w-4 shrink-0" />
            <span>
              {portalPreview ? <><span className="font-bold">{portal.data?.brand?.name || "Subscriber portal"}</span> · {ownerPreview ? "Owner" : "Subscriber"} preview · your own account</> : <>Previewing as <span className="font-bold">{label}</span> — your real role
              is <span className="font-bold capitalize">{user.realRole || "admin"}</span>.</>}
            </span>
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            {!ownerPreview && <button
              type="button"
              onClick={() => setShowHiddenCapabilities(true)}
              className="text-sm font-medium underline underline-offset-2 hover:opacity-80 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-900/40 rounded"
              data-testid="link-banner-hidden-capabilities"
            >
              {t("home.previewHiddenLink")}
            </button>}
            <Button
              size="sm"
              variant="outline"
              className="bg-white/90 hover:bg-white text-amber-900 border-amber-700/50 dark:bg-amber-50 dark:text-amber-900 dark:hover:bg-white"
              onClick={() => exitMutation.mutate()}
              disabled={exitMutation.isPending}
              data-testid="button-exit-role-view"
            >
              {exitMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
              ) : (
                <X className="h-3.5 w-3.5 mr-1.5" />
              )}
              {portalPreview ? "Exit preview" : "Exit role view"}
            </Button>
            {!portalPreview && <button
              type="button"
              onClick={() => setMinimized(true)}
              className="p-1 rounded hover:bg-amber-400/60 dark:hover:bg-amber-500/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-900/40"
              data-testid="button-minimize-role-banner"
              aria-label="Hide role preview banner"
              title="Hide banner"
            >
              <ChevronUp className="h-4 w-4" />
            </button>}
          </div>
        </div>
      </div>

      <HiddenCapabilitiesDialog
        open={showHiddenCapabilities}
        onOpenChange={setShowHiddenCapabilities}
        role={user.viewAsRole}
      />
    </>
  );
}
