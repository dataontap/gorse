import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Star, Loader2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

interface FeedbackEligibility {
  csat: { eligible: boolean; lastSubmittedAt: string | null };
  nps: {
    eligible: boolean;
    lastSubmittedAt: string | null;
    // Task #673: ISO timestamp of a recent eSIM activation (newest active
    // line, newer than the last NPS response). Overrides a local snooze once
    // so the survey shows on the first visit after activation.
    activationTrigger?: string | null;
  };
}

export function useFeedbackEligibility() {
  return useQuery<FeedbackEligibility>({ queryKey: ["/api/v1/me/feedback/eligibility"] });
}

interface CsatPromptProps {
  ticketId?: number | null;
  ticketStatus?: string | null;
  storageKeySuffix?: string;
}

export function CsatPrompt({ ticketId, ticketStatus, storageKeySuffix }: CsatPromptProps) {
  const { toast } = useToast();
  const eligibility = useFeedbackEligibility();
  const dismissKey = `csat-dismissed-${storageKeySuffix ?? ticketId ?? "global"}`;
  const [score, setScore] = useState<number>(0);
  const [hover, setHover] = useState<number>(0);
  const [comment, setComment] = useState("");
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(dismissKey) === "1";
    } catch {
      return false;
    }
  });

  const submit = useMutation({
    mutationFn: async () =>
      apiRequest("POST", "/api/v1/me/feedback/csat", {
        score,
        comment: comment.trim() || null,
        ticketId: ticketId ?? null,
      }),
    onSuccess: async () => {
      toast({ title: "Thanks for the feedback!" });
      try { window.localStorage.setItem(dismissKey, "1"); } catch {}
      setDismissed(true);
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/feedback/eligibility"] });
    },
    onError: (err: Error) =>
      toast({ title: "Couldn't submit feedback", description: err.message, variant: "destructive" }),
  });

  if (dismissed) return null;
  if (!eligibility.data?.csat.eligible) return null;
  // Only show after a support interaction has wrapped up.
  if (ticketStatus && !["resolved", "closed"].includes(ticketStatus)) return null;

  return (
    <Card data-testid="card-csat-prompt" className="border-purple-200 bg-gradient-to-br from-purple-50/50 to-pink-50/50 dark:from-purple-950/20 dark:to-pink-950/20">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">How was your support experience?</CardTitle>
        <CardDescription>Your rating helps us improve. Optional comment welcome.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-1" role="radiogroup" aria-label="CSAT rating">
          {[1, 2, 3, 4, 5].map((n) => {
            const filled = (hover || score) >= n;
            return (
              <button
                key={n}
                type="button"
                onMouseEnter={() => setHover(n)}
                onMouseLeave={() => setHover(0)}
                onClick={() => setScore(n)}
                aria-label={`${n} star${n === 1 ? "" : "s"}`}
                aria-checked={score === n}
                role="radio"
                className="p-1 rounded hover:scale-110 transition-transform"
                data-testid={`button-csat-star-${n}`}
              >
                <Star className={`h-7 w-7 ${filled ? "fill-yellow-400 text-yellow-500" : "text-muted-foreground"}`} />
              </button>
            );
          })}
        </div>
        <Textarea
          placeholder="Tell us more (optional)"
          value={comment}
          onChange={(e) => setComment(e.target.value.slice(0, 2000))}
          rows={3}
          data-testid="input-csat-comment"
        />
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              try { window.localStorage.setItem(dismissKey, "1"); } catch {}
              setDismissed(true);
            }}
            data-testid="button-csat-dismiss"
          >
            Not now
          </Button>
          <Button
            size="sm"
            onClick={() => submit.mutate()}
            disabled={score === 0 || submit.isPending}
            data-testid="button-csat-submit"
          >
            {submit.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
            <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
            Submit rating
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function NpsPrompt() {
  const { toast } = useToast();
  const eligibility = useFeedbackEligibility();
  const [open, setOpen] = useState(false);
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [snoozedUntil, setSnoozedUntil] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem("nps-snoozed-until");
      return raw ? parseInt(raw, 10) || 0 : 0;
    } catch {
      return 0;
    }
  });

  const submit = useMutation({
    mutationFn: async () =>
      apiRequest("POST", "/api/v1/me/feedback/nps", {
        score,
        comment: comment.trim() || null,
      }),
    onSuccess: async () => {
      toast({ title: "Thanks for the feedback!" });
      setOpen(false);
      setScore(null);
      setComment("");
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/feedback/eligibility"] });
    },
    onError: (err: Error) =>
      toast({ title: "Couldn't submit feedback", description: err.message, variant: "destructive" }),
  });

  // Auto-open the survey once when eligible and not snoozed. A recent eSIM
  // activation (Task #673) overrides an earlier snooze once — the moment of
  // highest signal — but never overrides the server-side 90-day throttle,
  // and never re-fires for the same activation after the user snoozes again.
  const activationTrigger = eligibility.data?.nps.activationTrigger ?? null;
  useEffect(() => {
    if (!eligibility.data?.nps.eligible) return;
    let seenTrigger: string | null = null;
    try {
      seenTrigger = window.localStorage.getItem("nps-activation-prompted");
    } catch {}
    const freshActivation = !!activationTrigger && activationTrigger !== seenTrigger;
    if (Date.now() < snoozedUntil && !freshActivation) return;
    if (freshActivation) {
      try { window.localStorage.setItem("nps-activation-prompted", activationTrigger!); } catch {}
    }
    setOpen(true);
  }, [eligibility.data?.nps.eligible, snoozedUntil, activationTrigger]);

  if (!eligibility.data?.nps.eligible) return null;

  const snooze = (days: number) => {
    const until = Date.now() + days * 24 * 60 * 60 * 1000;
    try { window.localStorage.setItem("nps-snoozed-until", String(until)); } catch {}
    setSnoozedUntil(until);
    setOpen(false);
  };

  const colorFor = (n: number) => {
    if (n <= 6) return "bg-red-100 text-red-700 hover:bg-red-200 dark:bg-red-900/40 dark:text-red-200";
    if (n <= 8) return "bg-yellow-100 text-yellow-700 hover:bg-yellow-200 dark:bg-yellow-900/40 dark:text-yellow-200";
    return "bg-green-100 text-green-700 hover:bg-green-200 dark:bg-green-900/40 dark:text-green-200";
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) snooze(7); else setOpen(true); }}>
      <DialogContent data-testid="dialog-nps-survey">
        <DialogHeader>
          <DialogTitle>How likely are you to recommend us?</DialogTitle>
          <DialogDescription>
            On a scale from 0 (not at all) to 10 (extremely likely).
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="grid grid-cols-11 gap-1">
            {Array.from({ length: 11 }, (_, i) => i).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setScore(n)}
                aria-pressed={score === n}
                className={`rounded-md py-2 text-sm font-medium border transition-colors ${
                  score === n ? "ring-2 ring-primary " : ""
                }${colorFor(n)}`}
                data-testid={`button-nps-${n}`}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Not at all likely</span>
            <span>Extremely likely</span>
          </div>
          <Textarea
            placeholder="What's the main reason for your score? (optional)"
            value={comment}
            onChange={(e) => setComment(e.target.value.slice(0, 2000))}
            rows={3}
            data-testid="input-nps-comment"
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => snooze(7)} data-testid="button-nps-snooze">
            Ask me later
          </Button>
          <Button
            onClick={() => submit.mutate()}
            disabled={score === null || submit.isPending}
            data-testid="button-nps-submit"
          >
            {submit.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
            Submit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
