import React, { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActivityBranch } from "@shared/git-activity-period";
import { Badge } from "@/components/ui/badge";

function tipTime(branch: ActivityBranch) {
  const time = Date.parse(branch.lastCommit?.date ?? "");
  return Number.isFinite(time) ? time : -Infinity;
}

/** Stack details on phones; never let long branch names widen the page. */
export function CodeActivityBranches({ branches }: { branches: ActivityBranch[] }) {
  const [expanded, setExpanded] = useState(false);
  const sorted = [...branches].sort(
    (a, b) =>
      tipTime(b) - tipTime(a) || Number(b.isCurrent) - Number(a.isCurrent) || a.name.localeCompare(b.name),
  );
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <div className="min-w-0 divide-y rounded-md border" data-testid="branch-details">
      {(expanded ? sorted : sorted.slice(0, 1)).map((branch) => (
        <div
          key={branch.name}
          className="grid min-w-0 gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
          data-testid={`branch-${branch.name}`}
        >
          <div className="min-w-0 space-y-1">
            <div className="break-all text-sm font-medium">{branch.name}</div>
            <div className="flex flex-wrap gap-1">
              {branch.isCurrent && (
                <Badge variant="secondary" className="text-[10px]">
                  Reported branch
                </Badge>
              )}
              <Badge variant="outline" className="text-[10px]">
                {branch.isRemote ? "Remote" : "Local ref"}
              </Badge>
            </div>
            {(branch.ahead !== 0 || branch.behind !== 0) && (
              <p className="text-xs text-muted-foreground">
                +{branch.ahead} / -{branch.behind}
              </p>
            )}
          </div>
          <div className="min-w-0 break-words text-xs">
            {branch.lastCommit ? (
              <>
                <code className="break-all">{branch.lastCommit.shortSha}</code>
                <p className="mt-1 break-words text-foreground">{branch.lastCommit.subject}</p>
                <p className="mt-1 text-muted-foreground">
                  {branch.lastCommit.authorName} ·{" "}
                  {Number.isFinite(tipTime(branch))
                    ? new Date(branch.lastCommit.date).toLocaleString()
                    : "Date unavailable"}
                </p>
              </>
            ) : (
              <p>Tip details unavailable</p>
            )}
          </div>
        </div>
      ))}
      {sorted.length > 1 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full gap-2 rounded-t-none"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show latest branch only" : `Show all ${sorted.length} branches`}
          <Chevron className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
