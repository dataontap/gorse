import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, Link } from "wouter";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PlayCircle, X, BookOpen, ArrowRight } from "lucide-react";

// Task #768: contextual walkthrough affordance.
//
// Route-aware global hint mounted once in App.tsx (alongside the TaaS help
// pill). Asks the server which published walkthrough articles document the
// page the user is currently on — the server already filters by the
// requester's effective role — and, when there's a match, shows a small
// floating "Watch how this works" chip. Clicking it plays the walkthrough
// video inline in a dialog (so the user never loses their place) with a link
// to the full Help Center article.

interface RouteWalkthrough {
  id: string;
  slug: string;
  title: { en: string; es: string };
  summary: { en: string; es: string };
  featureArea: string | null;
  videoAssetId: string | null;
  tryItPath: string | null;
  routes: string[];
  articlePath: string;
}

interface ForRouteResponse {
  path: string;
  matches: RouteWalkthrough[];
}

const HIDDEN_ROUTES = ["/login", "/sign-in", "/sign-up", "/support", "/help-center", "/partner/help-center"];

function dismissKey(path: string) {
  return `walkthroughHintDismissed:${path}`;
}

export function WalkthroughHint() {
  const [location] = useLocation();
  const [open, setOpen] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);

  const path = location.split("?")[0] || "/";
  const isHidden = HIDDEN_ROUTES.some((r) => path === r || path.startsWith(r + "/"));

  const { data } = useQuery<ForRouteResponse>({
    queryKey: ["/api/help/walkthroughs/for-route", path],
    queryFn: async () => {
      const res = await fetch(`/api/help/walkthroughs/for-route?path=${encodeURIComponent(path)}`, {
        credentials: "include",
      });
      if (!res.ok) return { path, matches: [] };
      return res.json();
    },
    enabled: !isHidden,
    staleTime: 5 * 60 * 1000,
  });

  const match = data?.matches?.[0] ?? null;

  // Per-page, per-session dismissal so the chip doesn't nag.
  const dismissed = useMemo(() => {
    if (dismissedAt === path) return true;
    try {
      return sessionStorage.getItem(dismissKey(path)) === "1";
    } catch {
      return false;
    }
  }, [path, dismissedAt]);

  if (isHidden || !match || dismissed) return null;

  const handleDismiss = () => {
    try {
      sessionStorage.setItem(dismissKey(path), "1");
    } catch {
      // best-effort
    }
    setDismissedAt(path);
  };

  return (
    <>
      <div
        className="fixed bottom-6 left-6 z-[9990] flex items-center gap-1 rounded-full border border-blue-200 dark:border-blue-800 bg-white/95 dark:bg-blue-950/90 shadow-lg backdrop-blur px-1.5 py-1"
        data-testid="walkthrough-hint"
      >
        <button
          onClick={() => setOpen(true)}
          className="flex items-center gap-1.5 pl-1.5 pr-1 py-0.5 text-xs font-medium text-blue-700 dark:text-blue-300 hover:text-blue-900 dark:hover:text-blue-100 transition-colors"
          data-testid="walkthrough-hint-open"
        >
          <PlayCircle className="h-4 w-4" />
          Watch how this works
        </button>
        <button
          onClick={handleDismiss}
          aria-label="Dismiss walkthrough hint"
          className="p-1 rounded-full text-muted-foreground hover:text-foreground transition-colors"
          data-testid="walkthrough-hint-dismiss"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <PlayCircle className="h-5 w-5 text-blue-600" />
              {match.title?.en}
            </DialogTitle>
            {match.summary?.en && (
              <DialogDescription>{match.summary.en}</DialogDescription>
            )}
          </DialogHeader>
          {match.videoAssetId ? (
            <video
              controls
              autoPlay
              preload="none"
              src={`/api/media/${match.videoAssetId}/file`}
              poster={`/api/media/${match.videoAssetId}/thumbnail`}
              className="w-full rounded-lg border border-border"
              data-testid="walkthrough-hint-video"
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              This walkthrough is available as a step-by-step article.
            </p>
          )}
          <DialogFooter className="flex-row justify-end gap-2">
            <Link to={match.articlePath} onClick={() => setOpen(false)}>
              <Button variant="outline" size="sm" className="gap-1.5" data-testid="walkthrough-hint-article">
                <BookOpen className="h-4 w-4" />
                Open full article
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
