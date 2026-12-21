import { useState, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";

export type DecisionRationale = { rationale: string; completeness?: 3 | 7 | 10 };

const COMPLETENESS_OPTIONS = [
  {
    score: 3 as const,
    label: "Puddle",
    desc: "Surface info only — quick judgment",
    activeClass:
      "border-blue-500 bg-blue-50 text-blue-900 dark:bg-blue-950 dark:text-blue-100",
  },
  {
    score: 7 as const,
    label: "Lake",
    desc: "Solid knowledge — checked the basics",
    activeClass:
      "border-teal-500 bg-teal-50 text-teal-900 dark:bg-teal-950 dark:text-teal-100",
  },
  {
    score: 10 as const,
    label: "Ocean",
    desc: "Full picture — considered all angles",
    activeClass:
      "border-indigo-500 bg-indigo-50 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-100",
  },
];

export function DecisionRationaleDialog({
  open,
  onOpenChange,
  title,
  description,
  actionLabel = "Confirm",
  destructive,
  isPending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  actionLabel?: string;
  destructive?: boolean;
  isPending?: boolean;
  onConfirm: (decision: DecisionRationale) => void;
}) {
  const [rationale, setRationale] = useState("");
  const [completeness, setCompleteness] = useState<3 | 7 | 10 | null>(null);

  useEffect(() => {
    if (!open) {
      setRationale("");
      setCompleteness(null);
    }
  }, [open]);

  const trimmed = rationale.trim();
  const valid = trimmed.length >= 8 && trimmed.length <= 500;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="dialog-decision-rationale">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <Label className="text-sm font-medium">
              Why are you doing this? <span className="text-red-500">*</span>
            </Label>
            <Textarea
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              placeholder="One-sentence reason an outsider could understand (8-500 chars)"
              rows={3}
              maxLength={500}
              data-testid="textarea-decision-rationale"
              autoFocus
            />
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>
                {trimmed.length < 8
                  ? `${8 - trimmed.length} more character${
                      8 - trimmed.length === 1 ? "" : "s"
                    } needed`
                  : "Looks good"}
              </span>
              <span>{trimmed.length}/500</span>
            </div>
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">
              How complete is your information?{" "}
              <span className="text-muted-foreground font-normal">(optional)</span>
            </Label>
            <div className="grid grid-cols-3 gap-2">
              {COMPLETENESS_OPTIONS.map(({ score, label, desc, activeClass }) => {
                const active = completeness === score;
                return (
                  <button
                    key={score}
                    type="button"
                    onClick={() =>
                      setCompleteness(active ? null : (score as 3 | 7 | 10))
                    }
                    className={`rounded-md border-2 p-2 text-left text-xs transition ${
                      active
                        ? activeClass
                        : "border-muted bg-background hover:bg-muted/40"
                    }`}
                    data-testid={`button-completeness-${score}`}
                  >
                    <div className="font-bold">
                      {label} <span className="opacity-70">({score})</span>
                    </div>
                    <div className="text-[10px] opacity-80 mt-0.5">{desc}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
            data-testid="button-decision-cancel"
          >
            Cancel
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            disabled={!valid || isPending}
            onClick={() =>
              onConfirm({
                rationale: trimmed,
                ...(completeness !== null ? { completeness } : {}),
              })
            }
            data-testid="button-decision-confirm"
          >
            {isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
            {actionLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
