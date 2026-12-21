import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { AlertTriangle, ArrowLeft, RefreshCw } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

const endpoint = "/api/v1/admin/auto-reload-brands";

export interface AutoReloadBrand {
  id: string;
  name: string;
  enabled: boolean;
  version: number;
  environment: string;
  carrierBrandId: string | null;
  triggerId: string | null;
  usageTriggerId: string | null;
  thresholdPercent: 10;
  reloadGB: 1;
  readinessReason: string | null;
}

interface Actor {
  id: string;
  role: string;
  viewAsRole?: string | null;
  organizationId?: string | null;
}

interface BrandDetail {
  brand: AutoReloadBrand;
  status: AutoReloadLiveTestStatus;
}

export interface AutoReloadLiveTestStatus {
  available: boolean;
  state: string;
  reason: string | null;
  thresholdRemainingPercent: 10;
  maxTopUpsPerLine: null;
  paymentMode: "mock";
  carrierMode: "live";
  expiresAt?: string | null;
  cohortCount: number;
  eligibleCount: number;
  completedCount: number;
  pendingCount: number;
  blockedCount: number;
  lastCallbackAt: string | null;
  lastEvaluationAt: string | null;
  canEvaluate: boolean;
  canCancel: boolean;
  globalAutomaticPurchasesEnabled: false;
  items: Array<{
    reference: string;
    state: string;
    reason: string | null;
    amount: string | null;
    currency: string | null;
    orderId: string | null;
  }>;
}

// Both effective role and organization matter when a platform operator previews a partner.
export function autoReloadLiveTestQueryKey(userId?: string, role = "owner", organizationId?: string | null) {
  return [endpoint, userId ?? "signed-out", role, organizationId ?? "no-organization"] as const;
}

function displayDate(value: string | null | undefined, empty: string) {
  if (!value) return empty;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value;
}

function assertBrand(body: AutoReloadBrand): void {
  if (!body || typeof body.id !== "string" || typeof body.name !== "string" ||
    typeof body.enabled !== "boolean" || !Number.isSafeInteger(body.version) || body.version < 1 ||
    typeof body.environment !== "string" || body.thresholdPercent !== 10 || body.reloadGB !== 1 ||
    !["carrierBrandId", "triggerId", "usageTriggerId", "readinessReason"].every(
      key => body[key as keyof AutoReloadBrand] === null || typeof body[key as keyof AutoReloadBrand] === "string",
    )) throw new Error("Unsupported brand policy response. Reload before making changes.");
}

async function loadStatus(scopeId: string): Promise<BrandDetail> {
  const response = await apiRequest("GET", `${endpoint}/${encodeURIComponent(scopeId)}`);
  const result = await response.json();
  assertBrand(result?.brand);
  if (result.brand.id !== scopeId) throw new Error("Brand scope mismatch. No evaluation is authorized.");
  const body = result?.status;
  if (
    typeof body?.available !== "boolean" || typeof body?.state !== "string" ||
    typeof body?.canEvaluate !== "boolean" || typeof body?.canCancel !== "boolean" ||
    body?.thresholdRemainingPercent !== 10 || body?.maxTopUpsPerLine !== null ||
    body?.paymentMode !== "mock" || body?.carrierMode !== "live" ||
    body?.globalAutomaticPurchasesEnabled !== false || !Array.isArray(body?.items) ||
    !["cohortCount", "eligibleCount", "completedCount", "pendingCount", "blockedCount"].every(
      (key) => Number.isSafeInteger(body[key]) && body[key] >= 0,
    )
  ) {
    throw new Error("Brand status returned an unsupported response. No evaluation is authorized.");
  }
  return result;
}

export default function AdminAutoReloadLiveTest() {
  const actor = useQuery<Actor>({ queryKey: ["/api/auth/user"], retry: false });
  const role = actor.data?.viewAsRole ?? actor.data?.role;
  const allowed = !!actor.data?.id && !actor.isError && ["owner", "admin", "partner"].includes(role ?? "");
  return (
    <div className="container mx-auto max-w-5xl space-y-6 px-4 py-8">
      <div className="flex flex-wrap items-center gap-4">
        <Link href="/admin" className="inline-flex items-center gap-1 text-sm underline underline-offset-2">
          <ArrowLeft className="h-4 w-4" /> Admin
        </Link>
        <h1 className="flex-1 text-2xl font-bold">Automatic top-ups — brand policies</h1>
      </div>
      <Card className="border-amber-500/40">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <AlertTriangle className="h-4 w-4" /> Real carrier purchases · mock customer payment
          </CardTitle>
          <CardDescription>
            Automatic top-ups add a real carrier 1 GB plan and can incur carrier costs. Customer payment is mocked; no customer money is collected.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>Brand policies default to ON for existing and future brands, including unbranded individual lines. Default ON is a saved preference, not proof that automation is runtime-ready.</p>
          <p>Recurring 1 GB top-ups default to a 10% remaining-data threshold, with no per-line top-up cap unless a subscriber saved one. Saved subscriber thresholds, count/spending limits, opt-outs and exclusions are respected. Eligible Global PAYG lines are scoped to their actual carrier brand.</p>
          <p>Evaluation checks current balances; it does not bypass the threshold. Duplicate-depletion protection still applies, while legitimate repeat depletion cycles can receive another top-up.</p>
          <p className="text-muted-foreground">Only server-confirmed status is shown. Mock payment approval, an order, or a submitted request does not prove carrier delivery. Pausing cannot undo already submitted purchases or their costs.</p>
        </CardContent>
      </Card>
      {actor.isLoading ? <Skeleton className="h-32 w-full" /> : actor.isError ? (
        <div role="alert" className="space-y-3 text-sm text-destructive">
          <p>Could not verify your account. {actor.error.message}</p>
          <Button variant="outline" onClick={() => void actor.refetch()}>Retry account</Button>
        </div>
      ) : allowed && actor.data && role ? (
        <BrandPolicies key={JSON.stringify(autoReloadLiveTestQueryKey(actor.data.id, role, actor.data.organizationId))}
          actor={actor.data} role={role} />
      ) : <p role="alert" className="text-sm text-destructive">Owner, admin, or partner access is required to manage brand policies.</p>}
    </div>
  );
}

function BrandPolicies({ actor, role }: { actor: Actor; role: string }) {
  const [selectedId, setSelectedId] = useState("");
  const accountKey = autoReloadLiveTestQueryKey(actor.id, role, actor.organizationId);
  const brands = useQuery({
    queryKey: [...accountKey, "list"],
    queryFn: async (): Promise<{ brands: AutoReloadBrand[] }> => {
      const body = await (await apiRequest("GET", endpoint)).json();
      if (!Array.isArray(body?.brands)) throw new Error("Unsupported brand list response.");
      body.brands.forEach(assertBrand);
      return body;
    },
    retry: false,
    staleTime: 10_000,
  });
  const selected = brands.data?.brands.find(brand => brand.id === selectedId) ?? brands.data?.brands[0];
  return (
    <>
      {brands.isLoading && <Skeleton className="h-32 w-full" />}
      {brands.isError ? (
        <div role="alert" className="space-y-3 text-sm text-destructive">
          <p>Could not load brand policies: {brands.error.message} No changes or evaluation are available.</p>
          <Button variant="outline" disabled={brands.isFetching} onClick={() => void brands.refetch()}>Reload brands</Button>
        </div>
      ) : brands.data && !selected ? (
        <Card><CardHeader><CardTitle className="text-base">No accessible brands</CardTitle>
          <CardDescription>No brand policies are available in your current organization and role.</CardDescription></CardHeader>
          <CardContent><Button variant="outline" onClick={() => void brands.refetch()}>Reload brands</Button></CardContent>
        </Card>
      ) : selected && (
        <>
          <div className="space-y-2">
            <Label htmlFor="auto-reload-brand">Brand scope</Label>
            <select id="auto-reload-brand" data-testid="select-auto-reload-brand"
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={selected.id} onChange={event => setSelectedId(event.target.value)}>
              {brands.data?.brands.map(brand => (
                <option key={brand.id} value={brand.id}>{brand.name} · {brand.environment}</option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">Settings, readiness, and purchase status below apply only to the selected brand.</p>
          </div>
          <BrandPanel key={selected.id} scopeId={selected.id} accountKey={accountKey} role={role} />
        </>
      )}
    </>
  );
}

function BrandPanel({ scopeId, accountKey, role }: {
  scopeId: string; accountKey: ReturnType<typeof autoReloadLiveTestQueryKey>; role: string;
}) {
  const status = useQuery({
    queryKey: [...accountKey, "detail", scopeId],
    queryFn: () => loadStatus(scopeId),
    staleTime: 10_000,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
  return (
    <>
      {status.isLoading && <Skeleton className="h-32 w-full" data-testid="live-test-loading" />}
      {status.error && (
        <div role="alert" className="space-y-3 text-sm text-destructive" data-testid="live-test-load-error">
          <p>Could not refresh brand status: {status.error.message} {status.data
            ? "Showing the last received status; actions are disabled until a successful reload."
            : "No live status is available."}</p>
          <Button variant="outline" disabled={status.isFetching} onClick={() => void status.refetch()}>Retry status</Button>
        </div>
      )}
      {status.data && <BrandControls detail={status.data} role={role} accountKey={accountKey}
        fetching={status.isFetching} loadError={status.isError}
        reload={async () => {
          const result = await status.refetch();
          if (result.error) throw result.error;
          if (!result.data) throw new Error("No refreshed brand policy was returned.");
          return result.data;
        }} />}
    </>
  );
}

function BrandControls({ detail, role, accountKey, fetching, loadError, reload }: {
  detail: BrandDetail; role: string; accountKey: ReturnType<typeof autoReloadLiveTestQueryKey>;
  fetching: boolean; loadError: boolean; reload: () => Promise<BrandDetail>;
}) {
  const { brand, status: data } = detail;
  const client = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState(brand);
  const [confirmation, setConfirmation] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const canEditBindings = role === "owner" || role === "admin";
  const bindingKeys = ["carrierBrandId", "triggerId", "usageTriggerId"] as const;
  const dirty = draft.enabled !== brand.enabled || (canEditBindings &&
    bindingKeys.some(key => (draft[key] ?? "") !== (brand[key] ?? "")));
  const conflict = draft.version !== brand.version;
  const invalidBindings = canEditBindings && bindingKeys.some(key => {
    const value = draft[key]?.trim();
    return !!value && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  });
  const action = useMutation({
    mutationFn: async (kind: "save" | "toggle" | "evaluate") => {
      const url = `${endpoint}/${encodeURIComponent(brand.id)}`;
      if (kind === "evaluate") {
        await apiRequest("POST", `${url}/evaluate`, { acknowledgeRealCarrierPurchase: true });
      } else {
        const payload = kind === "toggle"
          ? { version: brand.version, enabled: !brand.enabled }
          : {
            version: draft.version,
            enabled: draft.enabled,
            ...(canEditBindings ? Object.fromEntries(bindingKeys.map(key => [key, draft[key]?.trim() || null])) : {}),
          };
        const result = await (await apiRequest("PATCH", url, payload)).json();
        if (result?.saved !== true) throw new Error("Save was not confirmed. Reload to reconcile the policy.");
      }
    },
    onSuccess: async (_, kind) => {
      setConfirmation(false);
      setNeedsReload(true);
      toast({
        title: kind === "evaluate" ? "Evaluation requested" : "Brand policy saved",
        description: "Refreshing server-confirmed policy and status. Carrier delivery is not assumed.",
      });
      try {
        const fresh = await reload();
        setDraft(fresh.brand);
        setNeedsReload(false);
        setReloadError(null);
      } catch (error) {
        setReloadError(error instanceof Error ? error.message : "Reload failed.");
      }
      void client.invalidateQueries({ queryKey: [...accountKey, "list"] });
    },
    onError: () => {
      // A request may have reached the server. Require an explicit reload before retrying.
      setConfirmation(false);
      setNeedsReload(true);
      void client.invalidateQueries({ queryKey: [...accountKey, "detail", brand.id] });
    },
    retry: false,
  });
  const actionsBlocked = loadError || fetching || action.isPending || reloading || needsReload || conflict;
  const canEvaluate = !actionsBlocked && !dirty && brand.enabled &&
    brand.readinessReason === null && data.available && data.canEvaluate;
  const reloadPolicy = async () => {
    if (dirty && !window.confirm("Discard unsaved changes and reload this brand's policy?")) return;
    setReloading(true);
    setReloadError(null);
    try {
      const fresh = await reload();
      setDraft(fresh.brand);
      setNeedsReload(false);
      setConfirmation(false);
      action.reset();
    } catch (error) {
      setNeedsReload(true);
      setReloadError(error instanceof Error ? error.message : "Reload failed.");
    } finally { setReloading(false); }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{brand.name}</h2>
        <Button variant="outline" size="sm" disabled={fetching || action.isPending || reloading}
          onClick={() => void reloadPolicy()} data-testid="button-refresh-live-test">
          <RefreshCw className="mr-1.5 h-4 w-4" /> {reloading ? "Reloading…" : "Reload policy & status"}
        </Button>
      </div>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Saved brand policy</CardTitle>
            <Badge variant="outline" data-testid="brand-policy-enabled">{brand.enabled ? "ON" : "Paused"}</Badge>
          </div>
          <CardDescription>{brand.environment} · Version {brand.version} · 1 GB, default 10% remaining (subscriber overrides apply) · Until disabled</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <p className="break-all font-mono text-xs text-muted-foreground">Scope: {brand.id}</p>
          <p className="text-sm" data-testid="brand-readiness">
            Readiness: {brand.readinessReason ?? (data.available ? "Runtime available; line eligibility is checked for each purchase." : "Policy configured; runtime is not available. See server status below.")}
          </p>
          <div className="flex items-center gap-3">
            <Switch id="brand-auto-reload-enabled" checked={draft.enabled}
              disabled={actionsBlocked} onCheckedChange={enabled => setDraft(value => ({ ...value, enabled }))} />
            <Label htmlFor="brand-auto-reload-enabled">Enable automatic top-ups for this brand</Label>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {bindingKeys.map((key, index) => (
              <div className="space-y-2" key={key}>
                <Label htmlFor={`brand-${key}`}>{["Carrier brand ID", "Trigger ID", "Usage trigger ID"][index]}</Label>
                <Input id={`brand-${key}`} value={canEditBindings ? draft[key] ?? "" : brand[key] ?? ""}
                  placeholder="Not configured" disabled={!canEditBindings || actionsBlocked}
                  onChange={event => setDraft(value => ({ ...value, [key]: event.target.value }))}
                  autoComplete="off" spellCheck={false} />
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{canEditBindings
            ? "Bindings must be UUIDs. Clearing a field saves it as unconfigured. Saving ON or resuming can permit real purchases once runtime gates are ready."
            : "Partners can save the enabled preference only. A platform owner or admin must change carrier and trigger bindings."}</p>
          {invalidBindings && <p role="alert" className="text-sm text-destructive">Enter valid UUIDs for integration bindings, or leave them empty.</p>}
          {(conflict || needsReload) && <p role="alert" className="text-sm text-destructive">Reload policy & status before another action. Settings may have changed; unsaved edits have not been reapplied.</p>}
          <div className="flex flex-wrap gap-2">
            <Button disabled={actionsBlocked || !dirty || invalidBindings} onClick={() => action.mutate("save")} data-testid="button-save-brand-policy">
              {action.isPending && action.variables === "save" ? "Saving…" : "Save policy"}
            </Button>
            <Button variant="outline" disabled={actionsBlocked || dirty} onClick={() => action.mutate("toggle")} data-testid="button-toggle-brand-policy">
              {action.isPending && action.variables === "toggle" ? "Saving…" : brand.enabled ? "Pause automation" : "Resume automation"}
            </Button>
          </div>
          {dirty && <p className="text-xs text-muted-foreground">Unsaved changes. Save or reload before pausing, resuming, or evaluating.</p>}
          <p className="text-xs text-muted-foreground">Pausing saves this brand's preference as OFF and stops further automation. Already submitted purchases and unknown outcomes still require reconciliation.</p>
        </CardContent>
      </Card>

        <>
          {reloadError && <p role="alert" className="text-sm text-destructive">Reload failed: {reloadError} Use Reload policy & status to try again.</p>}
          {action.error && (
            <p role="alert" className="text-sm text-destructive" data-testid="live-test-action-error">
              Request failed: {action.error.message} Reload before retrying. Do not assume a failed request made no change or carrier purchase.
            </p>
          )}
          {data && (
            <>
              <Card data-testid="live-test-status">
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-base">Server runtime status</CardTitle>
                    <Badge variant="outline" data-testid="live-test-state">{data.state}</Badge>
                  </div>
                  {!data.available && <CardDescription>Runtime unavailable. Evaluation is disabled; the saved policy can still be changed.</CardDescription>}
                </CardHeader>
                <CardContent className="space-y-5">
                  <p className="text-sm" data-testid="live-test-reason">Reason: {data.reason ?? "No reason reported."}</p>
                  <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
                    {([
                      ["Brand cohort", "cohortCount"],
                      ["Eligible", "eligibleCount"],
                      ["Completed", "completedCount"],
                      ["Pending", "pendingCount"],
                      ["Blocked", "blockedCount"],
                    ] as const).map(([label, key]) => (
                      <div key={key}>
                        <dt className="text-xs text-muted-foreground">{label}</dt>
                        <dd className="text-2xl font-semibold" data-testid={`live-test-${key}`}>{data[key]}</dd>
                      </div>
                    ))}
                  </dl>
                  <dl className="grid gap-4 text-sm sm:grid-cols-3">
                    <div><dt className="text-xs text-muted-foreground">{data.expiresAt ? "Deadline" : "Duration"}</dt><dd>{displayDate(data.expiresAt, "Until disabled")}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Last callback</dt><dd>{displayDate(data.lastCallbackAt, "No callback reported")}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Last evaluation</dt><dd>{displayDate(data.lastEvaluationAt, "No evaluation reported")}</dd></div>
                  </dl>
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={!canEvaluate} onClick={() => setConfirmation(true)} data-testid="button-evaluate-live-test">
                      {action.isPending && action.variables === "evaluate" ? "Evaluating…" : "Check balances & evaluate"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">Status refreshes every 15 seconds while this page is open. Pending or unknown outcomes are not completed purchases.</p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Brand lines & order status</CardTitle>
                  <CardDescription>Opaque item references only; no subscriber identity is shown here. Amounts and currencies are reported by the server, not customer charges.</CardDescription>
                </CardHeader>
                <CardContent>
                  {data.items.length === 0 ? <p className="text-sm text-muted-foreground">No line or purchase items reported for this brand. An empty list does not confirm eligibility or delivery.</p> : (
                    <Table>
                      <TableHeader><TableRow>
                        <TableHead>Item reference</TableHead><TableHead>Status</TableHead><TableHead>Reason</TableHead>
                        <TableHead>Amount</TableHead><TableHead>Currency</TableHead><TableHead>Order</TableHead>
                      </TableRow></TableHeader>
                      <TableBody>{data.items.map((item) => (
                        <TableRow key={item.reference} data-testid={`live-test-item-${item.reference}`}>
                          <TableCell className="font-mono text-xs">{item.reference}</TableCell>
                          <TableCell><Badge variant="secondary">{item.state}</Badge></TableCell>
                          <TableCell className="text-sm">{item.reason ?? "No reason reported"}</TableCell>
                          <TableCell>{item.amount ?? "Not reported"}</TableCell>
                          <TableCell>{item.currency ?? "Not reported"}</TableCell>
                          <TableCell>{item.orderId ? (
                            <div className="space-y-1">
                              <p className="font-mono text-xs">{item.orderId}</p>
                              <Link href="/admin/orders" className="text-xs underline underline-offset-2">Order management</Link>
                            </div>
                          ) : "No order reported"}</TableCell>
                        </TableRow>
                      ))}</TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </>

      <AlertDialog open={confirmation} onOpenChange={(open) => {
        if (!action.isPending) setConfirmation(open);
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm real carrier evaluation — {brand.name}</AlertDialogTitle>
            <AlertDialogDescription>
              Evaluation checks current balances for this brand in {brand.environment}. Eligible lines at their effective remaining-data threshold can receive a real carrier 1 GB plan and incur carrier costs; saved thresholds, opt-outs and limits are not bypassed. Customer payment is mocked; no customer money is collected. Legitimate repeat depletion cycles can receive another top-up within saved limits, with duplicate-depletion protection. Submitted purchases and their costs cannot be undone by pausing.
            </AlertDialogDescription>
            <p className="break-all font-mono text-xs text-muted-foreground">Scope: {brand.id}</p>
          </AlertDialogHeader>
          {action.error && <p role="alert" className="text-sm text-destructive">Request failed: {action.error.message} Check refreshed status before trying again.</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={action.isPending}>Keep current state</AlertDialogCancel>
            <AlertDialogAction disabled={!canEvaluate} data-testid="button-confirm-live-test" onClick={(event) => {
              event.preventDefault();
              if (confirmation && canEvaluate) action.mutate("evaluate");
            }}>
              {action.isPending ? "Submitting…" : "Acknowledge real carrier costs & evaluate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}