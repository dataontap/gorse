// Task #246 — Brand-side MCP configuration panel.
//
// Lives inside the per-brand drawer. Lets an admin point WNOC at a brand's
// exclusion-zone endpoint, set polling interval and default MCC/MNC, and
// toggle dry-run. Secrets are held server-side encrypted; we surface only a
// "configured / not configured" hint and let admins overwrite them by typing.

import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Loader2, Save, ShieldCheck, Plug, AlertTriangle } from "lucide-react";

interface ConfigPayload {
  brandId: string;
  isEnabled: boolean;
  endpointUrl: string | null;
  syncIntervalSeconds: number | null;
  defaultMcc: string | null;
  defaultMnc: string | null;
  dryRun: boolean;
  recordsUnderMcpControl: number;
  lastSyncAt: string | null;
  lastError: string | null;
  hasApiKey: boolean;
  hasApiSecret: boolean;
  apiKeyMasked?: string | null;
  apiSecretMasked?: string | null;
}

export function BrandExclusionMcpConfig({ brandId }: { brandId: string }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const queryKey = ["/api/admin/brands", brandId, "exclusion-mcp-config"];

  const { data: cfg, isLoading } = useQuery<ConfigPayload>({
    queryKey,
    queryFn: async () => {
      const res = await fetch(`/api/admin/brands/${brandId}/exclusion-mcp-config`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load config");
      return res.json();
    },
  });

  const [form, setForm] = useState({
    isEnabled: false,
    endpointUrl: "",
    apiKey: "",
    apiSecret: "",
    syncIntervalSeconds: 600,
    defaultMcc: "",
    defaultMnc: "",
    dryRun: false,
  });

  // Hydrate form from server payload whenever the brand or config changes.
  useEffect(() => {
    if (!cfg) return;
    setForm({
      isEnabled: cfg.isEnabled,
      endpointUrl: cfg.endpointUrl ?? "",
      apiKey: "",
      apiSecret: "",
      syncIntervalSeconds: cfg.syncIntervalSeconds ?? 600,
      defaultMcc: cfg.defaultMcc ?? "",
      defaultMnc: cfg.defaultMnc ?? "",
      dryRun: cfg.dryRun,
    });
  }, [cfg, brandId]);

  type SavePayload = {
    isEnabled: boolean;
    endpointUrl: string | null;
    syncIntervalSeconds: number | null;
    defaultMcc: string | null;
    defaultMnc: string | null;
    dryRun: boolean;
    apiKey?: string;
    apiSecret?: string;
  };
  type TestResult = { ok: boolean; status?: number; latencyMs?: number; error?: string };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const body: SavePayload = {
        isEnabled: form.isEnabled,
        endpointUrl: form.endpointUrl || null,
        syncIntervalSeconds: Number(form.syncIntervalSeconds) || null,
        defaultMcc: form.defaultMcc || null,
        defaultMnc: form.defaultMnc || null,
        dryRun: form.dryRun,
      };
      if (form.apiKey) body.apiKey = form.apiKey;
      if (form.apiSecret) body.apiSecret = form.apiSecret;
      return apiRequest("PUT", `/api/admin/brands/${brandId}/exclusion-mcp-config`, body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
      toast({ title: "Saved", description: "MCP configuration updated" });
      setForm((f) => ({ ...f, apiKey: "", apiSecret: "" }));
    },
    onError: (e: Error) => toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  const testMutation = useMutation({
    mutationFn: async (): Promise<TestResult> => {
      const res = await fetch(`/api/admin/brands/${brandId}/exclusion-mcp-config/test`, {
        method: "POST",
        credentials: "include",
      });
      return res.json();
    },
    onSuccess: (r: TestResult) => {
      if (r.ok) toast({ title: "Connection OK", description: `HTTP ${r.status} in ${r.latencyMs}ms` });
      else toast({ title: "Connection failed", description: r.error || `HTTP ${r.status}`, variant: "destructive" });
    },
  });

  if (isLoading || !cfg) {
    return (
      <div className="py-8 flex justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-green-600" /> Sync status
          </CardTitle>
          <CardDescription>
            Live state for this brand's exclusion-zone MCP integration.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <Stat label="Enabled" value={cfg.isEnabled ? <Badge className="bg-green-100 text-green-700">On</Badge> : <Badge variant="secondary">Off</Badge>} />
            <Stat label="Records under MCP control" value={cfg.recordsUnderMcpControl} />
            <Stat label="Last sync" value={cfg.lastSyncAt ? new Date(cfg.lastSyncAt).toLocaleString() : "—"} />
            <Stat label="Mode" value={cfg.dryRun ? <Badge variant="outline">Dry-run</Badge> : <Badge className="bg-blue-100 text-blue-700">Live</Badge>} />
          </div>
          {cfg.lastError && (
            <Alert variant="destructive" className="mt-3">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">{cfg.lastError}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Configuration</CardTitle>
          <CardDescription>
            WNOC will accept pushes from this brand's MCP client and (if an
            endpoint is configured) poll it for diffs at the interval below.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          <div className="md:col-span-2 flex items-center justify-between border rounded-lg p-3">
            <div>
              <div className="text-sm font-medium">Enable MCP integration</div>
              <div className="text-xs text-muted-foreground">When off, push and pull are disabled and no exclusions sync.</div>
            </div>
            <Switch checked={form.isEnabled} onCheckedChange={(v) => setForm({ ...form, isEnabled: v })} />
          </div>

          <div className="md:col-span-2">
            <Label>Endpoint URL (for pull mode, optional)</Label>
            <Input
              placeholder="https://brand.example.com/mcp/exclusions"
              value={form.endpointUrl}
              onChange={(e) => setForm({ ...form, endpointUrl: e.target.value })}
            />
          </div>

          <div>
            <Label>API key {cfg.hasApiKey && <span className="text-[10px] text-muted-foreground">(stored: {cfg.apiKeyMasked || "•••"})</span>}</Label>
            <Input
              type="password"
              placeholder={cfg.hasApiKey ? "Leave blank to keep" : "Paste API key"}
              value={form.apiKey}
              onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
            />
          </div>
          <div>
            <Label>API secret {cfg.hasApiSecret && <span className="text-[10px] text-muted-foreground">(stored: {cfg.apiSecretMasked || "•••"})</span>}</Label>
            <Input
              type="password"
              placeholder={cfg.hasApiSecret ? "Leave blank to keep" : "Used for HMAC verification"}
              value={form.apiSecret}
              onChange={(e) => setForm({ ...form, apiSecret: e.target.value })}
            />
          </div>

          <div>
            <Label>Sync interval (seconds)</Label>
            <Input
              type="number"
              min={60}
              value={form.syncIntervalSeconds}
              onChange={(e) => setForm({ ...form, syncIntervalSeconds: parseInt(e.target.value) || 600 })}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>Default MCC</Label>
              <Input value={form.defaultMcc} onChange={(e) => setForm({ ...form, defaultMcc: e.target.value })} placeholder="310" />
            </div>
            <div>
              <Label>Default MNC</Label>
              <Input value={form.defaultMnc} onChange={(e) => setForm({ ...form, defaultMnc: e.target.value })} placeholder="260" />
            </div>
          </div>

          <div className="md:col-span-2 flex items-center justify-between border rounded-lg p-3">
            <div>
              <div className="text-sm font-medium">Dry-run mode</div>
              <div className="text-xs text-muted-foreground">Validate inbound MCP payloads but don't persist any exclusions.</div>
            </div>
            <Switch checked={form.dryRun} onCheckedChange={(v) => setForm({ ...form, dryRun: v })} />
          </div>

          <div className="md:col-span-2 flex flex-wrap gap-2">
            <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
              {saveMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
              Save configuration
            </Button>
            <Button variant="outline" onClick={() => testMutation.mutate()} disabled={!cfg.endpointUrl || testMutation.isPending}>
              {testMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Plug className="h-4 w-4 mr-2" />}
              Test connection
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="text-sm font-medium mt-0.5">{value}</div>
    </div>
  );
}
