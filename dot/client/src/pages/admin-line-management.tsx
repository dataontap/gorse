import { useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ArrowLeft, Phone, Plus, RefreshCw, ShieldCheck, ExternalLink, AlertTriangle, KeyRound, MapPin, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

interface OxioLine {
  id: string;
  userId: string;
  oxioEndUserId: string;
  lineId: string;
  brandId: string | null;
  countryCode: string;
  phoneNumber: string | null;
  iccid: string | null;
  activationUrl: string | null;
  activationCode: string | null;
  qrCodeUrl: string | null;
  qrCodeDataUrl: string | null;
  // Task #728: activation creds withheld — stale post-swap activation code.
  simCredentialFault?: boolean;
  simFaultReason?: string | null;
  status: string | null;
  planId: string | null;
  createdAt: string;
}

interface AppUser {
  id: string;
  email: string;
  oxioEndUserId?: string | null;
  oxioLastSyncEnv?: string | null;
  oxioSyncStatus?: string | null;
  role?: string;
}

interface CreateLineError {
  message: string;
  reason?: string;
  brandId?: string;
  brandIdSource?: string;
  oxioBaseUrl?: string;
  stage?: string;
  correlationId?: string;
}

function normalizedOxioEnvironment(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname) return null;
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

function lpaScheme(line: OxioLine): string | null {
  if (line.activationUrl) return line.activationUrl.startsWith("LPA:") ? line.activationUrl : `LPA:${line.activationUrl}`;
  if (line.activationCode) return `LPA:${line.activationCode}`;
  return null;
}

interface OxioBrandIdInfo {
  brandId: string | null;
  source: "override" | "developer_portal_staging" | "developer_portal_production" | "env" | "env_production" | "none";
  configured: boolean;
  reason?: string;
  oxioBaseUrl?: string;
  oxioEnvironment?: "staging" | "production";
  warning?: string;
}

export default function AdminLineManagement() {
  const { toast } = useToast();
  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const [countryCode, setCountryCode] = useState("US");
  const [detailsOpen, setDetailsOpen] = useState<OxioLine | null>(null);
  const [preferredAreaCode, setPreferredAreaCode] = useState("");
  const [areaCodeSuggestions, setAreaCodeSuggestions] = useState<
    Array<{ areaCode: string; city: string; state: string; distanceMi: number }>
  >([]);
  const [areaCodeOrigin, setAreaCodeOrigin] = useState<{ source: "browser" | "ip" | "none"; label: string | null }>({
    source: "none",
    label: null,
  });
  const [detectingAreaCode, setDetectingAreaCode] = useState(false);

  const [filterUserId, setFilterUserId] = useState<string>("__all__");
  const { data: brandIdInfo, isLoading: brandIdLoading } = useQuery<OxioBrandIdInfo>({
    queryKey: ["/api/admin/developer/oxio-brand-id"],
  });
  const { data: lines = [], isLoading: linesLoading } = useQuery<OxioLine[]>({
    queryKey: filterUserId === "__all__" ? ["/api/admin/oxio-lines"] : ["/api/admin/oxio-lines", filterUserId],
    queryFn: async () => {
      const url = filterUserId === "__all__" ? "/api/admin/oxio-lines" : `/api/admin/oxio-lines?userId=${encodeURIComponent(filterUserId)}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error(`Failed: ${res.status}`);
      return res.json();
    },
  });
  const { data: allLines = [] } = useQuery<OxioLine[]>({
    queryKey: ["/api/admin/oxio-lines"],
  });
  const { data: users = [] } = useQuery<AppUser[]>({
    queryKey: ["/api/crm/users"],
  });

  const lineByUser = useMemo(() => {
    const m = new Map<string, OxioLine>();
    allLines.forEach((l) => m.set(l.userId, l));
    return m;
  }, [allLines]);

  const userMap = useMemo(() => {
    const m = new Map<string, AppUser>();
    users.forEach((u) => m.set(u.id, u));
    return m;
  }, [users]);

  const [lastError, setLastError] = useState<CreateLineError | null>(null);
  const selectedUser = selectedUserId ? userMap.get(selectedUserId) : null;
  const selectedHasLine = selectedUser ? lineByUser.has(selectedUser.id) : false;
  const selectedHasOxioId = !!selectedUser?.oxioEndUserId;
  const brandIdConfigured = !!brandIdInfo?.configured;
  const currentOxioBaseUrl = brandIdInfo?.oxioBaseUrl || null;
  const selectedSyncEnv = selectedUser?.oxioLastSyncEnv ?? null;
  const normalizedSelectedSyncEnv = normalizedOxioEnvironment(selectedSyncEnv);
  const normalizedCurrentOxioBaseUrl = normalizedOxioEnvironment(currentOxioBaseUrl);
  const selectedIdentitySafe =
    !!selectedUser?.oxioEndUserId &&
    !!normalizedSelectedSyncEnv &&
    !!normalizedCurrentOxioBaseUrl &&
    normalizedSelectedSyncEnv === normalizedCurrentOxioBaseUrl;
  const selectedIdentityBlocked = !!selectedUser && !selectedIdentitySafe;
  const brandIdSourceLabel = (() => {
    switch (brandIdInfo?.source) {
      case "developer_portal_staging":
        return "Developer Portal (Staging)";
      case "developer_portal_production":
        return "Developer Portal (Production)";
      case "env_production":
        return "DOT_CARRIER_BRAND_ID production secret";
      case "env":
        return "Dot carrier brand ID environment variable (fallback)";
      case "override":
        return "request override";
      default:
        return "not configured";
    }
  })();

  const createLine = useMutation({
    mutationFn: async (force: boolean = false) => {
      const trimmed = preferredAreaCode.trim();
      const body: Record<string, unknown> = { userId: selectedUserId, countryCode, force };
      if (trimmed) body.preferredAreaCode = trimmed;
      const res = await fetch("/api/admin/oxio-lines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let parsed: any = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { message: text }; }
      if (!res.ok) {
        const errObj: CreateLineError = {
          message: parsed?.message || parsed?.error || `Request failed (${res.status})`,
          reason: parsed?.reason,
          brandId: parsed?.brandId,
          brandIdSource: parsed?.brandIdSource,
          oxioBaseUrl: parsed?.oxioBaseUrl,
          stage: parsed?.stage,
          correlationId: parsed?.correlationId,
        };
        throw Object.assign(new Error(errObj.message), { __details: errObj });
      }
      return parsed as OxioLine;
    },
    onSuccess: (line) => {
      setLastError(null);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/oxio-lines"] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/oxio/status"] });
      toast({ title: "Line provisioned", description: `LineId ${line.lineId}` });
      setSelectedUserId("");
      setPreferredAreaCode("");
      setDetailsOpen(line);
    },
    onError: (err: Error & { __details?: CreateLineError }) => {
      const details = err.__details || { message: err.message };
      setLastError(details);
      toast({ title: "Provisioning failed", description: details.message, variant: "destructive" });
    },
  });

  const rebindUser = useMutation({
    mutationFn: async (userId: string) => {
      const res = await apiRequest("POST", `/api/admin/developer/oxio/rebind/${userId}`);
      return res.json() as Promise<{ status: string; endUserId?: string; changed?: boolean; message?: string }>;
    },
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      toast({
        title: r.status === "linked" ? "Re-synced from Dot" : "Re-sync failed",
        description: r.message || (r.endUserId ? `endUserId=${r.endUserId}` : ""),
        variant: r.status === "linked" ? "default" : "destructive",
      });
      if (r.status === "linked") setLastError(null);
    },
    onError: (err: Error) => toast({ title: "Re-sync failed", description: err.message, variant: "destructive" }),
  });

  async function detectAreaCodes() {
    setDetectingAreaCode(true);
    try {
      let url = "/api/admin/oxio/area-codes/nearest?limit=3";
      // Try browser geolocation first; fall back to server-side IP lookup if denied or unavailable.
      const coords = await new Promise<{ lat: number; lng: number } | null>((resolve) => {
        if (!("geolocation" in navigator)) return resolve(null);
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => resolve(null),
          { timeout: 6000, maximumAge: 5 * 60 * 1000 },
        );
      });
      if (coords) {
        url += `&lat=${coords.lat}&lng=${coords.lng}`;
      }
      const res = await fetch(url, { credentials: "include" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || data?.error || `Lookup failed (${res.status})`);
      }
      const suggestions = Array.isArray(data?.suggestions) ? data.suggestions : [];
      setAreaCodeSuggestions(suggestions);
      setAreaCodeOrigin({ source: data?.source ?? "none", label: data?.originLabel ?? null });
      if (suggestions.length > 0 && !preferredAreaCode.trim()) {
        setPreferredAreaCode(suggestions[0].areaCode);
      }
      if (suggestions.length === 0) {
        toast({
          title: "Couldn't detect a location",
          description: data?.message || "Type a 3-digit area code below, or leave it blank to let Dot assign any number.",
        });
      }
    } catch (err) {
      toast({
        title: "Area code lookup failed",
        description: (err as Error).message,
        variant: "destructive",
      });
    } finally {
      setDetectingAreaCode(false);
    }
  }

  const refreshLines = useMutation({
    mutationFn: async (userId: string) =>
      (await apiRequest("POST", "/api/admin/oxio-lines/refresh", { userId })).json() as Promise<{ upserted: number }>,
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/oxio-lines"] });
      toast({ title: "Refreshed from Dot", description: `${r.upserted} line(s) reconciled` });
    },
    onError: (err: Error) => toast({ title: "Refresh failed", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="container mx-auto p-6 space-y-6" data-testid="page-line-management">
      <div className="flex items-center gap-3">
        <Link href="/admin">
          <Button variant="ghost" size="icon" data-testid="button-back-admin">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2"><Phone className="h-6 w-6" /> Line Management</h1>
          <p className="text-sm text-muted-foreground">
            Provision Dot eSIM lines and view LPA activation details. MCP inventory sync lives on the{" "}
            <Link href="/admin/esim-inventory" className="underline">eSIM Inventory page</Link>.
          </p>
        </div>
      </div>

      <Card data-testid="card-brand-id">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-amber-500" />
            Dot Brand ID
          </CardTitle>
          <CardDescription>
            Dot infers the brand from the active API credentials. The Brand ID shown here is validation metadata used
            to detect configuration or identity mismatches; it is never sent in the create-line request.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {brandIdLoading ? (
            <p className="text-sm text-muted-foreground">Loading brand configuration...</p>
          ) : brandIdConfigured ? (
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2 flex-wrap">
                <code className="px-2 py-1 bg-muted rounded font-mono text-sm" data-testid="text-brand-id">
                  {brandIdInfo!.brandId}
                </code>
                <Badge variant="secondary" data-testid="badge-brand-id-source">{brandIdSourceLabel}</Badge>
              </div>
              {brandIdInfo?.oxioBaseUrl && (
                <p className="text-xs text-muted-foreground" data-testid="text-oxio-base-url">
                  Dot environment: <code className="font-mono">{brandIdInfo.oxioBaseUrl}</code>
                  {brandIdInfo.oxioEnvironment ? ` (${brandIdInfo.oxioEnvironment})` : ""}
                </p>
              )}
              {brandIdInfo?.warning && (
                <p className="text-xs text-amber-700 dark:text-amber-300 font-medium" data-testid="warn-oxio-env-mismatch">
                  {brandIdInfo.warning}
                </p>
              )}
              {brandIdInfo?.source === "env" && (
                <p className="text-xs text-amber-700 dark:text-amber-300" data-testid="warn-brand-id-env-fallback">
                  Validation is using the <code className="font-mono">Dot carrier brand ID</code> environment fallback. Prefer
                  environment-specific validation metadata from a{" "}
                  {brandIdInfo?.oxioEnvironment === "production" ? "Production" : "Staging"} Developer Portal credential row
                  {brandIdInfo?.oxioEnvironment === "production" ? " or DOT_CARRIER_BRAND_ID" : ""}. This metadata is not part of the create-line payload.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Manage credentials in the{" "}
                <Link href="/admin/developers" className="underline" data-testid="link-developer-portal">
                  Developer Portal
                </Link>
                .
              </p>
            </div>
          ) : (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm" data-testid="empty-brand-id">
              <AlertTriangle className="h-4 w-4 mt-0.5 text-amber-600" />
              <div className="space-y-1">
                <p className="font-medium text-amber-900 dark:text-amber-200">No Brand ID validation metadata configured</p>
                {brandIdInfo?.reason && (
                  <p className="text-amber-800 dark:text-amber-300" data-testid="text-brand-id-reason">
                    {brandIdInfo.reason}
                  </p>
                )}
                <p className="text-amber-800 dark:text-amber-300">
                  {brandIdInfo?.oxioEnvironment === "production"
                    ? "Set the DOT_CARRIER_BRAND_ID secret, or add a Production row in the Developer Portal API credentials, to enable Brand ID validation. Dot will continue to infer the actual brand from the production credentials."
                    : "Add a Staging row in the Developer Portal API credentials to enable Brand ID validation. Dot will continue to infer the actual brand from those credentials."}
                </p>
                {brandIdInfo?.oxioBaseUrl && (
                  <p className="text-xs text-amber-800 dark:text-amber-300" data-testid="text-brand-id-env">
                    Active Dot environment: <code className="font-mono">{brandIdInfo.oxioBaseUrl}</code>
                    {brandIdInfo.oxioEnvironment ? ` (${brandIdInfo.oxioEnvironment})` : ""}
                  </p>
                )}
                <Link href="/admin/developers" className="inline-flex items-center gap-1 text-amber-900 dark:text-amber-200 underline" data-testid="link-developer-portal-empty">
                  Open Developer Portal <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Provision New Line</CardTitle>
          <CardDescription>Each Dot end user has a single eSIM line.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-3">
          <div className="space-y-2">
            <Label>End User</Label>
            <Select value={selectedUserId} onValueChange={setSelectedUserId}>
              <SelectTrigger data-testid="select-user"><SelectValue placeholder="Select a user..." /></SelectTrigger>
              <SelectContent>
                {(() => {
                  if (users.length === 0) {
                    return <SelectItem value="_none" disabled>No users</SelectItem>;
                  }
                  const available = users.filter((u) => !lineByUser.has(u.id));
                  if (available.length === 0) {
                    return <SelectItem value="_none" disabled>All users already have a line</SelectItem>;
                  }
                  return available.map((u) => {
                    const flag = !u.oxioEndUserId ? " (needs Dot ID)" : "";
                    return (
                      <SelectItem key={u.id} value={u.id}>{u.email}{flag}</SelectItem>
                    );
                  });
                })()}
              </SelectContent>
            </Select>
            {selectedUser && selectedHasLine && (
              <p className="text-xs text-amber-600">
                This user already has a line. Use Refresh to re-sync, or click "Force Provision" to add an additional line.
              </p>
            )}
            {selectedUser && selectedIdentityBlocked && (
              <div className="rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-2 text-xs text-amber-900 dark:text-amber-200 space-y-1" data-testid="warn-env-mismatch">
                <p className="font-medium flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> Identity re-sync required before provisioning</p>
                <p>
                  {!selectedHasOxioId
                    ? "This user has no verified Dot end-user identity."
                    : !normalizedSelectedSyncEnv
                      ? "The stored Dot sync environment is missing, blank, or invalid."
                      : !normalizedCurrentOxioBaseUrl
                        ? "The active Dot environment is unavailable or invalid."
                        : <>This identity was synced against <code className="font-mono">{selectedSyncEnv}</code>, not the active environment <code className="font-mono">{currentOxioBaseUrl}</code>.</>}
                  {" "}The Create and Force Provision actions remain blocked until re-sync verifies an identity under the active credentials.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => rebindUser.mutate(selectedUser.id)}
                  disabled={rebindUser.isPending}
                  data-testid="button-rebind-env-mismatch"
                >
                  <RefreshCw className={`mr-1 h-3 w-3 ${rebindUser.isPending ? "animate-spin" : ""}`} />
                  Re-sync user from Dot
                </Button>
              </div>
            )}
          </div>
          <div className="space-y-2">
            <Label>Country</Label>
            <Input value={countryCode} onChange={(e) => setCountryCode(e.target.value.toUpperCase())} maxLength={4} data-testid="input-country" />
          </div>
          <div className="space-y-2 md:col-span-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <Label htmlFor="input-area-code">Preferred area code (optional)</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={detectAreaCodes}
                disabled={detectingAreaCode}
                data-testid="button-detect-area-code"
              >
                {detectingAreaCode ? (
                  <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> Detecting...</>
                ) : (
                  <><MapPin className="mr-2 h-3.5 w-3.5" /> Detect from my location</>
                )}
              </Button>
            </div>
            {areaCodeSuggestions.length > 0 && (
              <div className="space-y-2" data-testid="area-code-suggestions">
                <p className="text-xs text-muted-foreground">
                  {areaCodeOrigin.source === "browser"
                    ? "Closest area codes to your current location:"
                    : `Closest area codes${areaCodeOrigin.label ? ` to ${areaCodeOrigin.label}` : ""} (based on your IP):`}
                </p>
                <div className="flex flex-wrap gap-2">
                  {areaCodeSuggestions.map((s) => {
                    const active = preferredAreaCode.trim() === s.areaCode;
                    return (
                      <button
                        type="button"
                        key={s.areaCode}
                        onClick={() => setPreferredAreaCode(s.areaCode)}
                        className={`rounded-md border px-3 py-2 text-left text-xs transition ${
                          active
                            ? "border-primary bg-primary/10 ring-1 ring-primary"
                            : "border-border hover:bg-muted"
                        }`}
                        data-testid={`chip-area-code-${s.areaCode}`}
                      >
                        <div className="font-mono text-sm font-semibold">{s.areaCode}</div>
                        <div className="text-muted-foreground">
                          {s.city}, {s.state} · {Math.round(s.distanceMi)} mi
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <Input
              id="input-area-code"
              value={preferredAreaCode}
              onChange={(e) => setPreferredAreaCode(e.target.value.replace(/\D/g, "").slice(0, 3))}
              placeholder="e.g. 415 — leave blank to let Dot assign any number"
              maxLength={3}
              inputMode="numeric"
              data-testid="input-preferred-area-code"
            />
            <p className="text-xs text-muted-foreground">
              When set, Dot tries to assign a number with this area code. If none are available, you'll see an error and can pick a different one.
            </p>
          </div>
          <div className="flex items-end gap-2 flex-wrap md:col-span-3">
            <Button
              onClick={() => createLine.mutate(false)}
              disabled={!selectedUserId || createLine.isPending || selectedIdentityBlocked || selectedHasLine}
              title={selectedIdentityBlocked ? "Identity re-sync is required before provisioning" : undefined}
              data-testid="button-create-line"
              className="flex-1 min-w-[140px]"
            >
              <Plus className="mr-2 h-4 w-4" />
              {createLine.isPending ? "Provisioning..." : "Create Line"}
            </Button>
            {selectedHasLine && (
              <Button
                variant="secondary"
                onClick={() => createLine.mutate(true)}
                disabled={createLine.isPending || selectedIdentityBlocked}
                title={selectedIdentityBlocked ? "Identity re-sync is required before provisioning" : undefined}
                data-testid="button-force-create-line"
              >
                Force Provision
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => selectedUserId && refreshLines.mutate(selectedUserId)}
              disabled={!selectedUserId || refreshLines.isPending || !selectedHasOxioId}
              data-testid="button-refresh-line"
              title="Refresh lines for this user from Dot"
            >
              <RefreshCw className={`h-4 w-4 ${refreshLines.isPending ? "animate-spin" : ""}`} />
            </Button>
          </div>
          {lastError && (
            <div className="md:col-span-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm space-y-2" data-testid="banner-create-line-error">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 mt-0.5 text-destructive" />
                <div className="space-y-1">
                  <p className="font-medium text-destructive">
                    {lastError.reason ? `Dot rejected the request (${lastError.reason})` : "Provisioning failed"}
                  </p>
                  <p className="text-foreground/90" data-testid="text-create-line-error">{lastError.message}</p>
                  {(lastError.brandId || lastError.brandIdSource || lastError.oxioBaseUrl) && (
                    <p className="text-xs text-muted-foreground">
                      {lastError.brandId && <>Brand validation metadata: <code className="font-mono">{lastError.brandId}</code> ({lastError.brandIdSource || "unknown source"}); it was not sent in createLine. </>}
                      {lastError.oxioBaseUrl && <>Dot base URL: <code className="font-mono">{lastError.oxioBaseUrl}</code>.</>}
                    </p>
                  )}
                  {(lastError.stage || lastError.correlationId) && (
                    <p className="text-xs text-muted-foreground">
                      {lastError.stage && <>Stage: <code className="font-mono">{lastError.stage}</code>. </>}
                      {lastError.correlationId && <>Reference: <code className="font-mono">{lastError.correlationId}</code>.</>}
                    </p>
                  )}
                </div>
              </div>
              {selectedUser && /environment|end_user|brand/i.test(lastError.reason || "") && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => rebindUser.mutate(selectedUser.id)}
                  disabled={rebindUser.isPending}
                  data-testid="button-rebind-after-error"
                >
                  <RefreshCw className={`mr-2 h-3.5 w-3.5 ${rebindUser.isPending ? "animate-spin" : ""}`} />
                   Re-sync identity before retrying
                </Button>
              )}
            </div>
          )}
          <div className="md:col-span-3 flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm">
            <ShieldCheck className="h-4 w-4 mt-0.5 text-emerald-600" />
            <p>
              <strong>Privacy notice:</strong> LPA activation details (QR code, activation URL, ICCID) are sensitive.
              Only Admins, Agents and Owners may view another user's LPA. End users see only their own line details.
              QR codes are generated on this server — activation data never leaves trusted systems.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <CardTitle>Provisioned Lines ({lines.length})</CardTitle>
              <CardDescription>
                {filterUserId === "__all__" ? "All eSIM lines created via Dot." : `Lines for ${userMap.get(filterUserId)?.email || filterUserId}.`}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Label className="text-xs text-muted-foreground">Filter by user:</Label>
              <Select value={filterUserId} onValueChange={setFilterUserId}>
                <SelectTrigger className="w-64" data-testid="select-filter-user"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All users</SelectItem>
                  {users.map((u) => (
                    <SelectItem key={u.id} value={u.id}>{u.email}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {linesLoading ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">No lines provisioned yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>ICCID</TableHead>
                  <TableHead>Country</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((l) => {
                  const u = userMap.get(l.userId);
                  return (
                    <TableRow key={l.id} data-testid={`row-line-${l.id}`}>
                      <TableCell>{u?.email || l.userId}</TableCell>
                      <TableCell>{l.phoneNumber || "—"}</TableCell>
                      <TableCell className="font-mono text-xs">{l.iccid || "—"}</TableCell>
                      <TableCell>{l.countryCode}</TableCell>
                      <TableCell><Badge variant="outline">{l.status || "pending"}</Badge></TableCell>
                      <TableCell>{new Date(l.createdAt).toLocaleDateString()}</TableCell>
                      <TableCell className="text-right space-x-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => refreshLines.mutate(l.userId)}
                          disabled={refreshLines.isPending}
                          data-testid={`button-row-refresh-${l.id}`}
                          title="Refresh this line from Dot"
                        >
                          <RefreshCw className={`h-4 w-4 ${refreshLines.isPending ? "animate-spin" : ""}`} />
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setDetailsOpen(l)} data-testid={`button-details-${l.id}`}>
                          View LPA
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!detailsOpen} onOpenChange={(o) => !o && setDetailsOpen(null)}>
        <DialogContent className="max-w-lg" data-testid="dialog-lpa">
          <DialogHeader>
            <DialogTitle>LPA Activation Details</DialogTitle>
            <DialogDescription>
              These activation details are sensitive. Share only with the assigned end user via a secure channel.
            </DialogDescription>
          </DialogHeader>
          {detailsOpen && (
            <div className="space-y-3 text-sm">
              {detailsOpen.simCredentialFault && (
                <div className="rounded-md border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-800 p-2 text-xs text-red-800 dark:text-red-200" data-testid="lpa-sim-fault-warning">
                  {detailsOpen.simFaultReason ||
                    "This line's activation code is known-dead (SIM swap changed the ICCID but the carrier kept the old code). Credentials are withheld — escalate to Dot support or re-run the SIM swap."}
                </div>
              )}
              <div><strong>User:</strong> {userMap.get(detailsOpen.userId)?.email || detailsOpen.userId}</div>
              <div><strong>Line ID:</strong> <code>{detailsOpen.lineId}</code></div>
              <div><strong>Phone:</strong> {detailsOpen.phoneNumber || "—"}</div>
              <div><strong>ICCID:</strong> <code>{detailsOpen.iccid || "—"}</code></div>
              <div><strong>Activation URL:</strong> <span className="break-all">{detailsOpen.activationUrl || "—"}</span></div>
              <div><strong>Activation Code:</strong> <code className="break-all">{detailsOpen.activationCode || "—"}</code></div>
              {lpaScheme(detailsOpen) && (
                <div>
                  <strong>LPA Link:</strong>{" "}
                  <a href={lpaScheme(detailsOpen)!} className="text-primary inline-flex items-center gap-1 break-all" data-testid="link-lpa">
                    {lpaScheme(detailsOpen)} <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
              {(detailsOpen.qrCodeUrl || detailsOpen.qrCodeDataUrl) && (
                <div className="flex justify-center pt-2">
                  {/* Prefer the upstream-provided QR URL when present; fall back to
                      the server-generated data URL derived from activation fields. */}
                  <img
                    src={detailsOpen.qrCodeUrl || detailsOpen.qrCodeDataUrl!}
                    alt="LPA QR Code"
                    className="border rounded"
                    width={256}
                    height={256}
                    data-testid="img-lpa-qr"
                  />
                </div>
              )}
              <p className="text-xs text-amber-700 dark:text-amber-400 pt-1">
                This activation code is sensitive — anyone with it can install your eSIM. Do not share publicly.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDetailsOpen(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
