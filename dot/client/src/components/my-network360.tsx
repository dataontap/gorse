// Task #548: "Network 360" subscriber-facing programmable connectivity panels.
//
// Every control here calls the /api/v1/me/network360/* endpoints, which are
// validated server-side by server/network360-user.ts — the exact same
// functions the "My Network 360" agent tools use, so the UI and the agent can
// never diverge in what they allow. The ObservabilityCard is reusable: the
// subscriber self-view reads /api/v1/me/network360/observability while the
// staff User 360 drill-down passes the /api/user360 equivalent (same
// deterministic telemetry slice, so both views line up).
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Plane,
  Satellite,
  Radio,
  Activity,
  Check,
  X,
  Loader2,
  SlidersHorizontal,
  Gauge,
  Luggage,
  MapPin,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

// ---------------------------------------------------------------------------
// Types mirroring server/network360-user.ts responses
// ---------------------------------------------------------------------------

interface SteeringEntry {
  country: string;
  enabled: boolean;
  steeringMode: string;
  userSteeringAllowed: boolean;
  carriers: { name: string; priority: string }[];
  preferredCarrier: string | null;
}

interface ConnectivityState {
  hasSubscription: boolean;
  subscription?: { id: number; status: string; planName: string | null };
  multiCountry?: boolean;
  homeCountries?: string[];
  roaming?: {
    supported: boolean;
    type: string | null;
    coverage: string | null;
    countries: string[];
    enabled: boolean;
    source: string;
  };
  steering?: SteeringEntry[];
  coverageCategories?: { category: string; kind: "home" | "roaming" | "everywhere"; actionable: boolean }[];
}

interface UsageSummary {
  hasSubscription: boolean;
  planName?: string | null;
  data?: { usedMB: number; allowanceGB: number | null; unlimited: boolean };
  voice?: { minutesUsed: number; allowanceMinutes: number | null; unlimited: boolean };
  sms?: { sent: number; allowance: number | null; unlimited: boolean };
}

interface MyAlerts {
  hasSubscription: boolean;
  footprint?: string[];
  alerts: { title: string; severity: string; type: string; region: string | null; lastSeenAt: string | null }[];
}

interface Network360Summary {
  state: ConnectivityState;
  usage: UsageSummary;
  alerts: MyAlerts;
}

interface CarrierMatrix {
  hasSubscription: boolean;
  countries: {
    country: string;
    enabled: boolean;
    steeringMode: string;
    userSteeringAllowed: boolean;
    preferredCarrier: string | null;
    carriers: {
      name: string;
      priority: string;
      preferred: boolean;
      live: { status: "normal" | "degraded" | "outage_risk"; activeAlerts: number };
    }[];
  }[];
  everywhere?: { category: string; informationalOnly: boolean; note: string } | null;
}

interface TripReadiness {
  ready: boolean;
  destinationCountry: string;
  checks: { key: string; ok: boolean; detail: string }[];
}

interface Observability {
  quality: {
    signalStrengthDbm: number;
    signalQuality: string;
    networkType: string;
    currentNetwork: string;
    roaming: boolean;
    connectionStatus: string;
    lastConnected: string;
    country: string;
    city: string;
  };
  attachEvents: {
    id: string;
    timestamp: string;
    eventType: string;
    description: string;
    networkType: string;
    location?: string;
  }[];
  dataSessions: {
    id: string;
    startTime: string;
    endTime: string | null;
    status: string;
    apn: string;
    ratType: string;
    dataUsedMB: number;
    uplinkMB: number;
    downlinkMB: number;
  }[];
}

const N360_KEYS = [
  ["/api/v1/me/network360/summary"],
  ["/api/v1/me/network360/carriers"],
  ["/api/v1/me/network360/observability"],
];

async function invalidateN360() {
  await Promise.all(N360_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

function liveBadge(live: { status: string; activeAlerts: number }) {
  if (live.status === "outage_risk")
    return (
      <Badge variant="outline" className="border-red-200 bg-red-50 text-red-700">
        Outage risk · {live.activeAlerts}
      </Badge>
    );
  if (live.status === "degraded")
    return (
      <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-700">
        Degraded · {live.activeAlerts}
      </Badge>
    );
  return (
    <Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-700">
      Normal
    </Badge>
  );
}

// ---------------------------------------------------------------------------
// 1 — Programmable connectivity (roaming toggle + coverage + trip readiness)
// ---------------------------------------------------------------------------

export function Network360ConnectivityCard() {
  const { toast } = useToast();
  const [tripCountry, setTripCountry] = useState("");
  const [trip, setTrip] = useState<TripReadiness | null>(null);
  // Confirmation step for the roaming write — mirrors the agent's
  // confirm-before-write behavior so no UI path applies a change silently.
  const [pendingRoaming, setPendingRoaming] = useState<boolean | null>(null);

  const q = useQuery<Network360Summary>({ queryKey: ["/api/v1/me/network360/summary"] });

  const roamingMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      const res = await apiRequest("POST", "/api/v1/me/network360/roaming", { enabled });
      return res.json();
    },
    onSuccess: async (data: { roamingEnabled: boolean }) => {
      toast({
        title: data.roamingEnabled ? "Roaming turned on" : "Roaming turned off",
        description: "Your preference is saved on your line.",
      });
      await invalidateN360();
    },
    onError: (err: Error) =>
      toast({ title: "Could not change roaming", description: err.message, variant: "destructive" }),
  });

  const tripMutation = useMutation({
    mutationFn: async (country: string) => {
      const res = await apiRequest("POST", "/api/v1/me/network360/trip-readiness", { country });
      return res.json() as Promise<TripReadiness>;
    },
    onSuccess: (data) => setTrip(data),
    onError: (err: Error) =>
      toast({ title: "Trip check failed", description: err.message, variant: "destructive" }),
  });

  const state = q.data?.state;
  const usage = q.data?.usage;
  const alerts = q.data?.alerts;

  return (
    <Card data-testid="card-n360-connectivity">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-gradient-to-br from-sky-500 to-blue-600 rounded-lg">
            <SlidersHorizontal className="h-5 w-5 text-white" />
          </div>
          <div>
            <CardTitle className="text-lg">Network 360 — Programmable connectivity</CardTitle>
            <CardDescription>
              Control roaming and check trip readiness — the same server-checked actions the My
              Network Agent uses
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ) : !state?.hasSubscription ? (
          <p className="text-sm text-muted-foreground">
            You need an active subscription to manage connectivity.
          </p>
        ) : (
          <>
            {/* Roaming toggle */}
            <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Plane
                  className={`h-4 w-4 shrink-0 ${
                    state.roaming?.enabled ? "text-emerald-600" : "text-muted-foreground"
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium">Roaming</div>
                  <div className="text-xs text-muted-foreground">
                    {state.roaming?.supported
                      ? `${state.roaming.type ?? "Included"} · ${
                          state.roaming.coverage === "allCountries"
                            ? "all countries"
                            : `${state.roaming?.countries.length ?? 0} countries`
                        } · ${
                          state.roaming.source === "user_preference"
                            ? "set by you"
                            : "plan default"
                        }`
                      : "Not included in your plan"}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {roamingMutation.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                )}
                <Switch
                  checked={!!state.roaming?.enabled}
                  disabled={!state.roaming?.supported || roamingMutation.isPending}
                  onCheckedChange={(v) => setPendingRoaming(v)}
                  data-testid="switch-n360-roaming"
                />
              </div>
            </div>

            <AlertDialog
              open={pendingRoaming !== null}
              onOpenChange={(open) => {
                if (!open) setPendingRoaming(null);
              }}
            >
              <AlertDialogContent data-testid="dialog-n360-roaming-confirm">
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Turn roaming {pendingRoaming ? "ON" : "OFF"}?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {pendingRoaming
                      ? `Roaming will be turned ON on your line${state.roaming?.type ? ` (${state.roaming.type})` : ""}. You'll be able to use your plan when traveling${state.roaming?.coverage === "allCountries" ? " in all covered countries" : state.roaming?.countries?.length ? ` in ${state.roaming.countries.length} covered countries` : ""}.`
                      : "Roaming will be turned OFF on your line. Your service won't work outside your plan's home countries until you turn it back on."}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel data-testid="button-n360-roaming-cancel">
                    Cancel
                  </AlertDialogCancel>
                  <AlertDialogAction
                    data-testid="button-n360-roaming-confirm"
                    onClick={() => {
                      if (pendingRoaming !== null) roamingMutation.mutate(pendingRoaming);
                      setPendingRoaming(null);
                    }}
                  >
                    Turn roaming {pendingRoaming ? "on" : "off"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>

            {/* Coverage categories */}
            {state.coverageCategories && state.coverageCategories.length > 0 && (
              <div>
                <div className="text-xs font-medium text-muted-foreground mb-1.5">
                  Where your plan works
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {state.coverageCategories.map((c) => (
                    <Badge
                      key={`${c.kind}-${c.category}`}
                      variant="outline"
                      className={
                        c.kind === "home"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : c.kind === "roaming"
                            ? "border-sky-200 bg-sky-50 text-sky-700"
                            : "border-violet-200 bg-violet-50 text-violet-700"
                      }
                      data-testid={`badge-n360-coverage-${c.kind}-${c.category}`}
                    >
                      {c.kind === "everywhere" && <Satellite className="h-3 w-3 mr-1" />}
                      {c.kind === "home" && <MapPin className="h-3 w-3 mr-1" />}
                      {c.kind === "roaming" && <Plane className="h-3 w-3 mr-1" />}
                      {c.category}
                      {!c.actionable && <span className="ml-1 opacity-70">(info only)</span>}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {/* Usage snapshot */}
            {usage?.hasSubscription && (
              <div className="grid gap-2 sm:grid-cols-3 text-sm">
                <div className="rounded-lg border p-2.5">
                  <div className="text-xs text-muted-foreground">Data</div>
                  <div className="font-medium" data-testid="text-n360-data-usage">
                    {(usage.data!.usedMB / 1024).toFixed(2)} GB
                    <span className="text-xs text-muted-foreground font-normal">
                      {" "}
                      / {usage.data!.unlimited ? "Unlimited" : `${usage.data!.allowanceGB} GB`}
                    </span>
                  </div>
                </div>
                <div className="rounded-lg border p-2.5">
                  <div className="text-xs text-muted-foreground">Voice</div>
                  <div className="font-medium">
                    {usage.voice!.minutesUsed} min
                    <span className="text-xs text-muted-foreground font-normal">
                      {" "}
                      /{" "}
                      {usage.voice!.unlimited
                        ? "Unlimited"
                        : `${usage.voice!.allowanceMinutes ?? "—"} min`}
                    </span>
                  </div>
                </div>
                <div className="rounded-lg border p-2.5">
                  <div className="text-xs text-muted-foreground">SMS</div>
                  <div className="font-medium">
                    {usage.sms!.sent} sent
                    <span className="text-xs text-muted-foreground font-normal">
                      {" "}
                      / {usage.sms!.unlimited ? "Unlimited" : `${usage.sms!.allowance ?? "—"}`}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Active alerts on the plan footprint */}
            {alerts?.hasSubscription && alerts.alerts.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 space-y-1.5">
                <div className="text-xs font-medium text-amber-800">
                  Network alerts that may affect you
                </div>
                {alerts.alerts.slice(0, 4).map((a, i) => (
                  <div key={i} className="text-xs text-amber-900 flex items-center gap-1.5">
                    <Activity className="h-3 w-3 shrink-0" />
                    <span className="truncate">
                      {a.title}
                      {a.region ? ` · ${a.region}` : ""}
                    </span>
                    <Badge variant="outline" className="ml-auto shrink-0 text-[10px] capitalize">
                      {a.severity}
                    </Badge>
                  </div>
                ))}
              </div>
            )}

            {/* Trip readiness */}
            <div className="rounded-lg border p-3 space-y-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Luggage className="h-4 w-4 text-muted-foreground" />
                Trip readiness check
              </div>
              <div className="flex gap-2">
                <div className="flex-1">
                  <Label htmlFor="n360-trip-country" className="sr-only">
                    Destination country
                  </Label>
                  <Input
                    id="n360-trip-country"
                    placeholder="Destination country, e.g. Mexico"
                    value={tripCountry}
                    onChange={(e) => setTripCountry(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && tripCountry.trim()) tripMutation.mutate(tripCountry.trim());
                    }}
                    data-testid="input-n360-trip-country"
                  />
                </div>
                <Button
                  onClick={() => tripMutation.mutate(tripCountry.trim())}
                  disabled={!tripCountry.trim() || tripMutation.isPending}
                  data-testid="button-n360-trip-check"
                >
                  {tripMutation.isPending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
                  Check
                </Button>
              </div>
              {trip && (
                <div className="space-y-1.5" data-testid="result-n360-trip">
                  <div className="flex items-center gap-2">
                    <Badge
                      className={
                        trip.ready
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                          : "bg-amber-50 text-amber-700 border-amber-200"
                      }
                      data-testid="badge-n360-trip-ready"
                    >
                      {trip.ready ? "Ready for your trip" : "Action needed"}
                    </Badge>
                    <span className="text-xs text-muted-foreground">{trip.destinationCountry}</span>
                  </div>
                  {trip.checks.map((c) => (
                    <div key={c.key} className="flex items-start gap-2 text-xs">
                      {c.ok ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600 mt-0.5 shrink-0" />
                      ) : (
                        <X className="h-3.5 w-3.5 text-red-600 mt-0.5 shrink-0" />
                      )}
                      <span className={c.ok ? "text-muted-foreground" : "text-foreground font-medium"}>
                        {c.detail}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 2 — Per-country multi-carrier view (steering config × live carrier status)
// ---------------------------------------------------------------------------

export function Network360CarriersCard() {
  const { toast } = useToast();
  const q = useQuery<CarrierMatrix>({ queryKey: ["/api/v1/me/network360/carriers"] });
  // Confirmation step for the steering write — mirrors the agent's
  // confirm-before-write behavior so no UI path applies a change silently.
  const [pendingSteering, setPendingSteering] = useState<{
    country: string;
    carrier: string;
  } | null>(null);

  const steeringMutation = useMutation({
    mutationFn: async (vars: { country: string; carrier: string }) => {
      const res = await apiRequest("POST", "/api/v1/me/network360/steering", vars);
      return res.json();
    },
    onSuccess: async (data: { country: string; preferredCarrier: string }) => {
      toast({
        title: "Network preference saved",
        description: `${data.preferredCarrier} is now preferred in ${data.country}.`,
      });
      await invalidateN360();
    },
    onError: (err: Error) =>
      toast({ title: "Could not set preference", description: err.message, variant: "destructive" }),
  });

  return (
    <Card data-testid="card-n360-carriers">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-gradient-to-br from-fuchsia-500 to-purple-600 rounded-lg">
            <Radio className="h-5 w-5 text-white" />
          </div>
          <div>
            <CardTitle className="text-lg">Networks by country</CardTitle>
            <CardDescription>
              Available carriers per country with live status — pick a preferred network where your
              plan allows it
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {q.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-20 w-full rounded-lg" />
            <Skeleton className="h-20 w-full rounded-lg" />
          </div>
        ) : !q.data?.hasSubscription ? (
          <p className="text-sm text-muted-foreground">
            You need an active subscription to see carrier options.
          </p>
        ) : q.data.countries.length === 0 && !q.data.everywhere ? (
          <p className="text-sm text-muted-foreground">
            Your plan does not have per-country network steering configured.
          </p>
        ) : (
          <>
            {q.data.countries.map((c) => (
              <div
                key={c.country}
                className="rounded-lg border p-3 space-y-2"
                data-testid={`country-n360-${c.country}`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-sm font-medium flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
                    {c.country}
                  </div>
                  <Badge variant="outline" className="text-[10px] capitalize">
                    {c.userSteeringAllowed
                      ? "You choose the network"
                      : `Managed: ${c.steeringMode}`}
                  </Badge>
                </div>
                <div className="space-y-1.5">
                  {c.carriers.map((carrier) => (
                    <div
                      key={carrier.name}
                      className="flex items-center gap-2 text-sm rounded-md border p-2"
                      data-testid={`carrier-n360-${c.country}-${carrier.name}`}
                    >
                      <span className="font-medium truncate">{carrier.name}</span>
                      <span className="text-[10px] text-muted-foreground capitalize">
                        {carrier.priority}
                      </span>
                      {carrier.preferred && (
                        <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]">
                          <Check className="h-2.5 w-2.5 mr-0.5" />
                          Preferred
                        </Badge>
                      )}
                      <span className="ml-auto shrink-0 flex items-center gap-1.5">
                        {liveBadge(carrier.live)}
                        {c.userSteeringAllowed && !carrier.preferred && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 text-xs px-2"
                            disabled={steeringMutation.isPending}
                            onClick={() =>
                              setPendingSteering({ country: c.country, carrier: carrier.name })
                            }
                            data-testid={`button-n360-prefer-${c.country}-${carrier.name}`}
                          >
                            Prefer
                          </Button>
                        )}
                      </span>
                    </div>
                  ))}
                  {c.carriers.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      No carriers configured for this country.
                    </p>
                  )}
                </div>
              </div>
            ))}
            {q.data.everywhere && (
              <div
                className="rounded-lg border border-violet-200 bg-violet-50/50 p-3"
                data-testid="section-n360-everywhere"
              >
                <div className="flex items-center gap-2 text-sm font-medium text-violet-900">
                  <Satellite className="h-4 w-4" />
                  {q.data.everywhere.category}
                  <Badge variant="outline" className="text-[10px] border-violet-300 text-violet-700">
                    Informational only
                  </Badge>
                </div>
                <p className="text-xs text-violet-800 mt-1">{q.data.everywhere.note}</p>
              </div>
            )}

            <AlertDialog
              open={pendingSteering !== null}
              onOpenChange={(open) => {
                if (!open) setPendingSteering(null);
              }}
            >
              <AlertDialogContent data-testid="dialog-n360-steering-confirm">
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Set preferred network in {pendingSteering?.country}?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {pendingSteering
                      ? `Your line will prefer ${pendingSteering.carrier} whenever you're in ${pendingSteering.country}. You can change this preference at any time.`
                      : ""}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel data-testid="button-n360-steering-cancel">
                    Cancel
                  </AlertDialogCancel>
                  <AlertDialogAction
                    data-testid="button-n360-steering-confirm"
                    onClick={() => {
                      if (pendingSteering) steeringMutation.mutate(pendingSteering);
                      setPendingSteering(null);
                    }}
                  >
                    Prefer {pendingSteering?.carrier}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 3 — D2C observability (my connection) — reused by the staff User 360 view
// ---------------------------------------------------------------------------

export function Network360ObservabilityCard({
  queryKey = ["/api/v1/me/network360/observability"],
  description = "Live view of your own connection — signal, network attach events, and data sessions",
}: {
  queryKey?: (string | undefined)[];
  description?: string;
}) {
  const q = useQuery<Observability>({
    queryKey,
    enabled: queryKey.every((k) => k !== undefined && k !== null),
  });

  const quality = q.data?.quality;

  return (
    <Card data-testid="card-n360-observability">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-gradient-to-br from-cyan-500 to-teal-600 rounded-lg">
            <Gauge className="h-5 w-5 text-white" />
          </div>
          <div>
            <CardTitle className="text-lg">My connection</CardTitle>
            <CardDescription>{description}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg" />
          </div>
        ) : !q.data ? (
          <p className="text-sm text-muted-foreground">Connection data is not available.</p>
        ) : (
          <>
            <div className="grid gap-2 grid-cols-2 md:grid-cols-4 text-sm">
              <div className="rounded-lg border p-2.5">
                <div className="text-xs text-muted-foreground">Signal</div>
                <div className="font-medium" data-testid="text-n360-signal">
                  {quality!.signalStrengthDbm} dBm
                  <span className="text-xs text-muted-foreground font-normal capitalize">
                    {" "}
                    · {quality!.signalQuality}
                  </span>
                </div>
              </div>
              <div className="rounded-lg border p-2.5">
                <div className="text-xs text-muted-foreground">Network</div>
                <div className="font-medium truncate">
                  {quality!.currentNetwork}
                  <span className="text-xs text-muted-foreground font-normal">
                    {" "}
                    · {quality!.networkType}
                  </span>
                </div>
              </div>
              <div className="rounded-lg border p-2.5">
                <div className="text-xs text-muted-foreground">Status</div>
                <div className="font-medium capitalize flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      quality!.connectionStatus === "online"
                        ? "bg-emerald-500"
                        : quality!.connectionStatus === "roaming"
                          ? "bg-sky-500"
                          : "bg-red-500"
                    }`}
                  />
                  {quality!.connectionStatus}
                  {quality!.roaming && (
                    <Plane className="h-3 w-3 text-sky-600" aria-label="Roaming" />
                  )}
                </div>
              </div>
              <div className="rounded-lg border p-2.5">
                <div className="text-xs text-muted-foreground">Location</div>
                <div className="font-medium truncate">
                  {quality!.city}, {quality!.country}
                </div>
              </div>
            </div>

            {q.data.attachEvents.length > 0 && (
              <div>
                <div className="text-xs font-medium text-muted-foreground mb-1.5">
                  Recent network events
                </div>
                <div className="space-y-1.5">
                  {q.data.attachEvents.slice(0, 5).map((e) => (
                    <div
                      key={e.id}
                      className="flex items-center gap-2 text-xs rounded-md border p-2"
                      data-testid={`event-n360-${e.id}`}
                    >
                      <Activity className="h-3 w-3 text-muted-foreground shrink-0" />
                      <span className="font-medium capitalize shrink-0">
                        {e.eventType.replace(/_/g, " ")}
                      </span>
                      <span className="text-muted-foreground truncate">{e.description}</span>
                      <span className="ml-auto shrink-0 text-muted-foreground">
                        {new Date(e.timestamp).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {q.data.dataSessions.length > 0 && (
              <div>
                <div className="text-xs font-medium text-muted-foreground mb-1.5">
                  Data sessions
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-muted-foreground">
                        <th className="py-1 pr-3 font-medium">Started</th>
                        <th className="py-1 pr-3 font-medium">Status</th>
                        <th className="py-1 pr-3 font-medium">APN</th>
                        <th className="py-1 pr-3 font-medium">RAT</th>
                        <th className="py-1 font-medium text-right">Data</th>
                      </tr>
                    </thead>
                    <tbody>
                      {q.data.dataSessions.slice(0, 5).map((s) => (
                        <tr key={s.id} className="border-t" data-testid={`session-n360-${s.id}`}>
                          <td className="py-1.5 pr-3">{new Date(s.startTime).toLocaleString()}</td>
                          <td className="py-1.5 pr-3">
                            <Badge
                              variant="outline"
                              className={
                                s.status === "active"
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 text-[10px]"
                                  : "text-muted-foreground text-[10px]"
                              }
                            >
                              {s.status}
                            </Badge>
                          </td>
                          <td className="py-1.5 pr-3 font-mono">{s.apn}</td>
                          <td className="py-1.5 pr-3">{s.ratType}</td>
                          <td className="py-1.5 text-right">
                            {s.dataUsedMB.toFixed(0)} MB
                            <span className="text-muted-foreground">
                              {" "}
                              (↑{s.uplinkMB.toFixed(0)} ↓{s.downlinkMB.toFixed(0)})
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
