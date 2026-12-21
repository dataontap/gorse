import { useState } from "react";
import { apiRequest } from "@/lib/queryClient";
import { useQuery } from "@tanstack/react-query";
import type { SubscriptionEvent as BaseSubscriptionEvent } from "@shared/schema";

interface SubscriptionEvent extends BaseSubscriptionEvent {
  actorName?: string | null;
}
import {
  Plus,
  Play,
  Pause,
  RotateCcw,
  XCircle,
  Trash2,
  ArrowUpDown,
  Zap,
  RefreshCw,
  Camera,
  History,
  UserCog,
  Bell,
  Clock,
  Filter,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  CheckCircle2,
  Wifi,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";

const eventIconMap: Record<string, LucideIcon> = {
  subscription_created: Plus,
  activated: Play,
  suspended: Pause,
  resumed: RotateCcw,
  cancelled: XCircle,
  terminated: Trash2,
  plan_changed: ArrowUpDown,
  booster_added: Zap,
  renewed: RefreshCw,
  snapshot_created: Camera,
  snapshot_restored: History,
  profile_updated: UserCog,
  invoice_reminder_set: Bell,
};

const eventColorMap: Record<string, string> = {
  subscription_created: "bg-green-500",
  activated: "bg-green-500",
  suspended: "bg-orange-500",
  resumed: "bg-teal-500",
  cancelled: "bg-red-500",
  terminated: "bg-red-700",
  plan_changed: "bg-blue-500",
  booster_added: "bg-purple-500",
  renewed: "bg-teal-500",
  snapshot_created: "bg-indigo-500",
  snapshot_restored: "bg-indigo-600",
  profile_updated: "bg-gray-500",
  invoice_reminder_set: "bg-yellow-500",
};

const eventLabelMap: Record<string, string> = {
  subscription_created: "Subscription Created",
  activated: "Activated",
  suspended: "Suspended",
  resumed: "Resumed",
  cancelled: "Cancelled",
  terminated: "Terminated",
  plan_changed: "Plan Changed",
  booster_added: "Booster Added",
  renewed: "Renewed",
  snapshot_created: "Snapshot Created",
  snapshot_restored: "Snapshot Restored",
  profile_updated: "Profile Updated",
  invoice_reminder_set: "Invoice Reminder",
};

const ALL_EVENT_TYPES = Object.keys(eventLabelMap);

function getEventDescription(event: SubscriptionEvent): string {
  const label = eventLabelMap[event.eventType] || event.eventType;
  if (event.fromState && event.toState && event.fromState !== event.toState) {
    return `${label}: ${event.fromState} → ${event.toState}`;
  }
  return label;
}

function getActorDisplay(event: SubscriptionEvent): { label: string; variant: "self" | "staff" | "system" } {
  if (!event.actorId) return { label: "System", variant: "system" };
  if (event.actorId === event.userId) return { label: "Self-service", variant: "self" };
  const name = event.actorName || event.actorId;
  return { label: `by ${name}`, variant: "staff" };
}

function PlanChangeDetails({ metadata }: { metadata: Record<string, any> }) {
  const [expanded, setExpanded] = useState(false);
  const beforeSnapshot = metadata?.beforeSnapshot;
  const afterSnapshot = metadata?.afterSnapshot;
  const oldPlanId = metadata?.oldPlanId;
  const newPlanId = metadata?.newPlanId;
  const oxio = metadata?.oxio as
    | {
        reprovisionRequired?: boolean;
        skipped?: boolean;
        required?: boolean;
        oldServiceProfileId?: string | null;
        newServiceProfileId?: string | null;
      }
    | undefined;

  if (!oldPlanId && !newPlanId && !beforeSnapshot && !afterSnapshot && !oxio) return null;

  const oxioIndicator = oxio
    ? (oxio.required ?? oxio.reprovisionRequired ?? !oxio.skipped)
    : null;

  return (
    <div className="mt-2">
      {oxioIndicator !== null && (
        <OxioReprovisionBadge required={!!oxioIndicator} oxio={oxio!} />
      )}
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline mt-1"
      >
        {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        {expanded ? "Hide details" : "Show before/after"}
      </button>
      {expanded && (
        <div className="mt-2 grid grid-cols-2 gap-3 text-xs">
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-2">
            <p className="font-medium text-red-700 dark:text-red-400 mb-1">Previous Plan</p>
            <p className="font-semibold">{beforeSnapshot?.planName || oldPlanId || "Unknown"}</p>
            {beforeSnapshot?.planPrice != null && (
              <p className="text-muted-foreground">
                {beforeSnapshot.planCurrency || "USD"} {parseFloat(beforeSnapshot.planPrice).toFixed(2)}
              </p>
            )}
          </div>
          <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-md p-2">
            <p className="font-medium text-green-700 dark:text-green-400 mb-1">New Plan</p>
            <p className="font-semibold">{afterSnapshot?.planName || newPlanId || "Unknown"}</p>
            {afterSnapshot?.planPrice != null && (
              <p className="text-muted-foreground">
                {afterSnapshot.planCurrency || "USD"} {parseFloat(afterSnapshot.planPrice).toFixed(2)}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function OxioReprovisionBadge({
  required,
  oxio,
}: {
  required: boolean;
  oxio: {
    oldServiceProfileId?: string | null;
    newServiceProfileId?: string | null;
  };
}) {
  if (required) {
    return (
      <div
        data-testid="oxio-reprovision-required"
        className="flex items-start gap-2 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300"
      >
        <Wifi className="h-3.5 w-3.5 mt-0.5 shrink-0" />
        <div>
          <p className="font-medium">
            Different service profile — SIM will be reprovisioned with Dot
          </p>
          {(oxio.oldServiceProfileId || oxio.newServiceProfileId) && (
            <p className="text-[11px] opacity-80 mt-0.5">
              Service Profile {oxio.oldServiceProfileId ?? "none"} → {oxio.newServiceProfileId ?? "none"}
            </p>
          )}
        </div>
      </div>
    );
  }
  return (
    <div
      data-testid="oxio-reprovision-skipped"
      className="flex items-start gap-2 rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/20 px-2.5 py-1.5 text-xs text-emerald-800 dark:text-emerald-300"
    >
      <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0" />
      <div>
        <p className="font-medium">
          Same service profile — no SIM reprovisioning required
        </p>
        {oxio.oldServiceProfileId && (
          <p className="text-[11px] opacity-80 mt-0.5">
            Service Profile {oxio.oldServiceProfileId}
          </p>
        )}
      </div>
    </div>
  );
}

function SnapshotDetails({ metadata }: { metadata: Record<string, any> }) {
  if (!metadata?.snapshotId && !metadata?.snapshotName) return null;

  return (
    <div className="mt-1 text-xs text-muted-foreground bg-muted/50 rounded px-2 py-1">
      Checkpoint: {metadata.snapshotName || `#${metadata.snapshotId}`}
    </div>
  );
}

function ActorBadge({ event }: { event: SubscriptionEvent }) {
  const { label, variant } = getActorDisplay(event);
  if (variant === "staff") {
    return <span className="text-xs text-amber-600 dark:text-amber-400">{label}</span>;
  }
  return <span className="text-xs text-muted-foreground">{label}</span>;
}

function TimelineSkeleton() {
  return (
    <div className="space-y-0 relative">
      <div className="absolute left-[15px] top-2 bottom-2 w-px bg-border" />
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex gap-3 py-3 relative">
          <Skeleton className="w-8 h-8 rounded-full shrink-0 z-10" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function AccountEventsTimeline({ userId }: { userId: string }) {
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const { data: events, isLoading, isError, error } = useQuery<SubscriptionEvent[]>({
    queryKey: ["/api/crm/users", userId, "subscription-events", reloadKey],
    queryFn: async () => (await apiRequest("GET", `/api/crm/users/${encodeURIComponent(userId)}/subscription-events`)).json(),
  });

  const toggleType = (type: string) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  };

  const clearFilters = () => {
    setSelectedTypes([]);
    setDateFrom("");
    setDateTo("");
  };

  const retryLoad = () => {
    setReloadKey((value) => value + 1);
  };

  const errorMessage = (error as Error | undefined)?.message || "";
  const isMissingTableError = errorMessage.includes("subscription_events") && errorMessage.includes("does not exist");
  // Raw JSON-parse failures (e.g. the server returned HTML instead of JSON)
  // and HTML payloads are meaningless to users — suppress them and rely on
  // the generic friendly message instead.
  const isUnreadableError =
    /unexpected token|is not valid json|<!doctype|<html/i.test(errorMessage);
  const displayErrorMessage = isUnreadableError ? "" : errorMessage;

  const filteredEvents = (events || [])
    .filter((e) => {
      if (selectedTypes.length > 0 && !selectedTypes.includes(e.eventType)) return false;
      if (dateFrom) {
        const from = new Date(dateFrom);
        if (new Date(e.createdAt!).getTime() < from.getTime()) return false;
      }
      if (dateTo) {
        const to = new Date(dateTo);
        to.setHours(23, 59, 59, 999);
        if (new Date(e.createdAt!).getTime() > to.getTime()) return false;
      }
      return true;
    })
    .sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime());

  const hasActiveFilters = selectedTypes.length > 0 || dateFrom || dateTo;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between flex-wrap gap-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Clock className="h-5 w-5" />
            Account Events Timeline
          </CardTitle>
          <div className="flex items-center gap-2 flex-wrap">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1">
                  <Filter className="h-3.5 w-3.5" />
                  Event Type
                  {selectedTypes.length > 0 && (
                    <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">
                      {selectedTypes.length}
                    </Badge>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-64 p-3" align="end">
                <div className="space-y-1.5 max-h-72 overflow-y-auto">
                  {ALL_EVENT_TYPES.map((type) => {
                    const Icon = eventIconMap[type] || Clock;
                    const active = selectedTypes.includes(type);
                    return (
                      <button
                        key={type}
                        onClick={() => toggleType(type)}
                        className={`flex items-center gap-2 w-full rounded-md px-2 py-1.5 text-sm transition-colors ${
                          active
                            ? "bg-primary/10 text-primary font-medium"
                            : "hover:bg-muted text-foreground"
                        }`}
                      >
                        <div
                          className={`w-5 h-5 rounded-full ${eventColorMap[type] || "bg-gray-500"} flex items-center justify-center`}
                        >
                          <Icon className="h-2.5 w-2.5 text-white" />
                        </div>
                        {eventLabelMap[type] || type}
                      </button>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>

            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1">
                  <CalendarDays className="h-3.5 w-3.5" />
                  Date Range
                  {(dateFrom || dateTo) && (
                    <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">!</Badge>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-64 p-3" align="end">
                <div className="space-y-3">
                  <div>
                    <label className="text-xs font-medium text-muted-foreground mb-1 block">From</label>
                    <Input
                      type="date"
                      value={dateFrom}
                      onChange={(e) => setDateFrom(e.target.value)}
                      className="h-8 text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground mb-1 block">To</label>
                    <Input
                      type="date"
                      value={dateTo}
                      onChange={(e) => setDateTo(e.target.value)}
                      className="h-8 text-sm"
                    />
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            {hasActiveFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="text-xs">
                Clear
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <TimelineSkeleton />
        ) : isError ? (
          <div className="py-12 text-center text-muted-foreground max-w-md mx-auto">
            <div className="mx-auto mb-3 h-12 w-12 rounded-full bg-red-50 dark:bg-red-950/30 flex items-center justify-center">
              <AlertCircle className="h-6 w-6 text-destructive" />
            </div>
            <p className="text-lg font-semibold text-foreground">Couldn’t load account events</p>
            <p className="text-sm mt-2">
              {isMissingTableError
                ? "The event history is not ready yet on this environment."
                : "Something went wrong while loading this user’s timeline."}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2 flex-wrap">
              <Button variant="outline" size="sm" onClick={retryLoad}>
                Retry
              </Button>
              {isMissingTableError && (
                <span className="text-xs text-muted-foreground">
                  Missing database table: subscription_events
                </span>
              )}
            </div>
            {!isMissingTableError && displayErrorMessage && (
              <p className="text-xs mt-3 text-muted-foreground break-words">{displayErrorMessage}</p>
            )}
          </div>
        ) : !events || events.length === 0 ? (
          <div className="py-12 text-center text-muted-foreground">
            <Clock className="h-12 w-12 mx-auto mb-3 opacity-20" />
            <p className="text-lg font-medium">No events yet</p>
            <p className="text-sm">Account events will appear here as they occur.</p>
          </div>
        ) : filteredEvents.length === 0 ? (
          <div className="py-12 text-center text-muted-foreground">
            <Filter className="h-12 w-12 mx-auto mb-3 opacity-20" />
            <p className="text-lg font-medium">No matching events</p>
            <p className="text-sm">Try adjusting your filters to see more events.</p>
          </div>
        ) : (
          <div className="space-y-0 relative">
            <div className="absolute left-[15px] top-2 bottom-2 w-px bg-border" />
            {filteredEvents.map((event) => {
              const Icon = eventIconMap[event.eventType] || Clock;
              const color = eventColorMap[event.eventType] || "bg-gray-500";
              const isPlanChange = event.eventType === "plan_changed";
              const isSnapshotRestore = event.eventType === "snapshot_restored";
              const meta = event.metadata as Record<string, any> | null;

              return (
                <div key={event.id} className="flex gap-3 py-2.5 relative">
                  <div
                    className={`w-8 h-8 rounded-full ${color} flex items-center justify-center shrink-0 z-10 shadow-sm`}
                  >
                    <Icon className="h-3.5 w-3.5 text-white" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium">{getEventDescription(event)}</span>
                      <Badge variant="outline" className="text-[10px]">
                        {eventLabelMap[event.eventType] || event.eventType}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground flex-wrap">
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {new Date(event.createdAt!).toLocaleString()}
                      </span>
                      <ActorBadge event={event} />
                    </div>
                    {isPlanChange && meta && (
                      <PlanChangeDetails metadata={meta} />
                    )}
                    {isSnapshotRestore && meta && (
                      <SnapshotDetails metadata={meta} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
