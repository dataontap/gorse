// Task #246 — UI building blocks for the new Exclusion-Zones features.
// Lives outside admin-coverage.tsx so the page file stays readable; everything
// here is a self-contained tab/drawer that the page can drop into shadcn Tabs.

import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { DemoReportButton } from "@/components/DemoReportButton";
import { format } from "date-fns";
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  Loader2, Plus, Upload, FileJson, AlertTriangle, Radio, Trash2,
  ChevronRight, Activity, BarChart3,
} from "lucide-react";

// Local type-only view of the brand record returned by /api/admin/brands.
interface BrandLite {
  id: string;
  name: string;
}

// Category metadata is duplicated client-side so the UI doesn't need a
// dedicated /api/coverage/categories round-trip; keep aligned with
// EXCLUSION_CATEGORIES in shared/schema.ts.
export const CATEGORY_META: Record<
  "brand_excluded" | "no_coverage" | "temporary_outage",
  { label: string; chipClass: string; dot: string; help: string }
> = {
  brand_excluded: {
    label: "Brand-Excluded",
    chipClass: "bg-purple-100 text-purple-800 border-purple-200",
    dot: "bg-purple-500",
    help: "Cells the brand has chosen to exclude (policy / coverage area control).",
  },
  no_coverage: {
    label: "No Coverage",
    chipClass: "bg-red-100 text-red-800 border-red-200",
    dot: "bg-red-500",
    help: "Confirmed permanent absence of coverage at this location.",
  },
  temporary_outage: {
    label: "Temporary Outage",
    chipClass: "bg-orange-100 text-orange-800 border-orange-200",
    dot: "bg-orange-500",
    help: "Time-bound disruption; auto-clears at outage end.",
  },
};

export type ExclusionCategory = keyof typeof CATEGORY_META;
export type RanIdentifierType = "lac" | "cell_id";
export type ReportingRange = "24h" | "7d" | "30d";

export interface SingleExclusionPayload {
  latitude: number;
  longitude: number;
  radius?: number;
  category: ExclusionCategory;
  countryCode: string;
  brandId: string | null;
  isPermanent: boolean;
  reason?: string;
  startsAt?: string;
  endsAt?: string;
  status: "partial" | "dead_zone";
}

export interface CsvImportResult {
  hexagonsCreated?: number;
  rowsParsed?: number;
}

// ---------------------------------------------------------------------------
// SingleAddPointForm — quick add of one geographic exclusion. Used inside
// the Bulk Upload tab so admins don't have to format JSON for one-off cases.
// ---------------------------------------------------------------------------
export function SingleAddPointForm({ brands }: { brands: BrandLite[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    latitude: "",
    longitude: "",
    radius: "",
    countryCode: "US",
    category: "brand_excluded" as keyof typeof CATEGORY_META,
    brandId: "" as string,
    isPermanent: true,
    startsAt: "",
    endsAt: "",
    reason: "",
  });

  const m = useMutation({
    mutationFn: async () => {
      const lat = parseFloat(form.latitude);
      const lng = parseFloat(form.longitude);
      if (!isFinite(lat) || !isFinite(lng)) throw new Error("Latitude and longitude are required");
      const body: SingleExclusionPayload = {
        latitude: lat,
        longitude: lng,
        radius: form.radius ? parseFloat(form.radius) : undefined,
        category: form.category,
        countryCode: form.countryCode,
        brandId: form.brandId || null,
        isPermanent: form.isPermanent,
        reason: form.reason || undefined,
        startsAt: !form.isPermanent && form.startsAt ? new Date(form.startsAt).toISOString() : undefined,
        endsAt: !form.isPermanent && form.endsAt ? new Date(form.endsAt).toISOString() : undefined,
        status: form.category === "temporary_outage" ? "partial" : "dead_zone",
      };
      return apiRequest("POST", "/api/coverage/exclusions", body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/dead-zones"] });
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/update-log"] });
      toast({ title: "Exclusion created" });
      setForm((f) => ({ ...f, latitude: "", longitude: "", radius: "", reason: "" }));
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Plus className="h-4 w-4" /> Add a single exclusion point
        </CardTitle>
        <CardDescription>
          For one-off exclusions you don't need to author JSON for.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-3">
        <div>
          <Label>Latitude</Label>
          <Input value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })} placeholder="37.7749" />
        </div>
        <div>
          <Label>Longitude</Label>
          <Input value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })} placeholder="-122.4194" />
        </div>
        <div>
          <Label>Radius (m, optional)</Label>
          <Input value={form.radius} onChange={(e) => setForm({ ...form, radius: e.target.value })} placeholder="500" />
        </div>
        <div>
          <Label>Category</Label>
          <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v as ExclusionCategory, isPermanent: v !== "temporary_outage" })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {Object.entries(CATEGORY_META).map(([k, m]) => (
                <SelectItem key={k} value={k}>{m.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Country</Label>
          <Select value={form.countryCode} onValueChange={(v) => setForm({ ...form, countryCode: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="US">United States</SelectItem>
              <SelectItem value="CA">Canada</SelectItem>
              <SelectItem value="MX">Mexico</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Brand (optional)</Label>
          <Select value={form.brandId || "global"} onValueChange={(v) => setForm({ ...form, brandId: v === "global" ? "" : v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="global">All brands (global)</SelectItem>
              {brands.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {form.category === "temporary_outage" && (
          <>
            <div>
              <Label>Outage starts</Label>
              <Input type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} />
            </div>
            <div>
              <Label>Outage ends</Label>
              <Input type="datetime-local" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} />
            </div>
          </>
        )}
        <div className="md:col-span-3">
          <Label>Reason (optional)</Label>
          <Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Tower maintenance" />
        </div>
        <div className="md:col-span-3">
          <Button onClick={() => m.mutate()} disabled={m.isPending}>
            {m.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Plus className="h-4 w-4 mr-2" />}
            Create exclusion
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// CsvUploadCard — file picker for the new /bulk-exclusions-csv endpoint.
// ---------------------------------------------------------------------------
export function CsvUploadCard({ brands }: { brands: BrandLite[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [country, setCountry] = useState("US");
  const [brandId, setBrandId] = useState("");
  const [category, setCategory] = useState<keyof typeof CATEGORY_META | "">("");

  const m = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Pick a CSV file first");
      const fd = new FormData();
      fd.append("file", file);
      fd.append("country", country);
      if (brandId) fd.append("brandId", brandId);
      if (category) fd.append("category", category);
      const res = await fetch("/api/coverage/bulk-exclusions-csv", {
        method: "POST",
        credentials: "include",
        body: fd,
      });
      if (!res.ok) throw new Error(`Upload failed: ${res.status}`);
      return res.json();
    },
    onSuccess: (r: CsvImportResult) => {
      toast({ title: "CSV imported", description: `${r.hexagonsCreated ?? 0} hexagons created from ${r.rowsParsed ?? 0} rows` });
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/dead-zones"] });
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/update-log"] });
      setFile(null);
    },
    onError: (e: Error) => toast({ title: "CSV import failed", description: e.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Upload className="h-4 w-4" /> CSV bulk upload
        </CardTitle>
        <CardDescription>
          Header row: <code className="text-xs">latitude,longitude,radius,status,category,reason,startsAt,endsAt</code>
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-4">
        <div className="md:col-span-2">
          <Label>CSV file</Label>
          <Input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        <div>
          <Label>Country</Label>
          <Select value={country} onValueChange={setCountry}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="US">US</SelectItem>
              <SelectItem value="CA">CA</SelectItem>
              <SelectItem value="MX">MX</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Brand (optional)</Label>
          <Select value={brandId || "global"} onValueChange={(v) => setBrandId(v === "global" ? "" : v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="global">All brands</SelectItem>
              {brands.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="md:col-span-2">
          <Label>Default category (used when CSV row omits it)</Label>
          <Select value={category || "auto"} onValueChange={(v) => setCategory(v === "auto" ? "" : (v as ExclusionCategory))}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Per-row (no default)</SelectItem>
              {Object.entries(CATEGORY_META).map(([k, m]) => (
                <SelectItem key={k} value={k}>{m.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="md:col-span-4">
          <Button onClick={() => m.mutate()} disabled={!file || m.isPending}>
            {m.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
            Import CSV
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// RAN Exclusions tab — brand-scoped LAC / Cell ID list with single-add and
// JSON/CSV bulk import. Clicking a row opens the detail drawer.
// ---------------------------------------------------------------------------
interface RanExclusion {
  id: string;
  brandId: string;
  type: "lac" | "cell_id";
  identifier: string;
  mcc: string;
  mnc: string;
  exclusionCategory: "brand_excluded" | "no_coverage" | "temporary_outage";
  status: "active" | "expired" | "removed";
  isPermanent: boolean;
  outageStartsAt?: string | null;
  expiresAt?: string | null;
  reason?: string | null;
  source?: string | null;
  externalRef?: string | null;
  createdAt: string;
}

export function RanExclusionsTab({
  brands,
  initialBrandId,
  onOpenDetail,
}: {
  brands: BrandLite[];
  // Task #250 — when admins arrive via a coverage-map deep-link the
  // page passes the brand from the URL so the table doesn't show the
  // wrong brand behind the drawer.
  initialBrandId?: string | null;
  onOpenDetail: (kind: "ran" | "hex", id: string) => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedBrand, setSelectedBrand] = useState<string>(initialBrandId || brands[0]?.id || "");
  const [filterType, setFilterType] = useState<string>("all");
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [bulkText, setBulkText] = useState("");
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [form, setForm] = useState({
    type: "cell_id" as "lac" | "cell_id",
    identifier: "",
    mcc: "310",
    mnc: "260",
    category: "brand_excluded" as keyof typeof CATEGORY_META,
    reason: "",
    expiresAt: "",
  });

  const queryKey = useMemo(
    () => [
      "/api/coverage/ran-exclusions",
      selectedBrand,
      filterType,
      filterCategory,
      search,
    ],
    [selectedBrand, filterType, filterCategory, search],
  );

  const { data: rows = [], isLoading } = useQuery<RanExclusion[]>({
    queryKey,
    queryFn: async () => {
      if (!selectedBrand) return [];
      const params = new URLSearchParams({ brandId: selectedBrand });
      if (filterType !== "all") params.set("type", filterType);
      if (filterCategory !== "all") params.set("category", filterCategory);
      if (search.trim()) params.set("search", search.trim());
      const res = await fetch(`/api/coverage/ran-exclusions?${params}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!selectedBrand,
  });

  const addMutation = useMutation({
    mutationFn: async () => {
      if (!selectedBrand) throw new Error("Pick a brand first");
      if (!form.identifier.trim()) throw new Error("Identifier required");
      return apiRequest("POST", "/api/coverage/ran-exclusions", {
        brandId: selectedBrand,
        type: form.type,
        identifier: form.identifier.trim(),
        mcc: form.mcc,
        mnc: form.mnc,
        exclusionCategory: form.category,
        reason: form.reason || null,
        expiresAt: form.category === "temporary_outage" && form.expiresAt
          ? new Date(form.expiresAt).toISOString()
          : null,
        isPermanent: form.category !== "temporary_outage",
        status: "active",
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/ran-exclusions"] });
      toast({ title: "RAN exclusion added" });
      setForm({ ...form, identifier: "", reason: "" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/coverage/ran-exclusions/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/ran-exclusions"] });
      toast({ title: "Removed" });
    },
  });

  const bulkJsonMutation = useMutation({
    mutationFn: async () => {
      if (!selectedBrand) throw new Error("Pick a brand first");
      let parsed: unknown;
      try { parsed = JSON.parse(bulkText); } catch { throw new Error("Invalid JSON"); }
      const arr = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === "object" && Array.isArray((parsed as { rows?: unknown }).rows)
            ? (parsed as { rows: unknown[] }).rows
            : null);
      if (!Array.isArray(arr)) throw new Error("JSON must be an array or { rows: [...] }");
      return apiRequest("POST", "/api/coverage/ran-exclusions/bulk", {
        brandId: selectedBrand,
        rows: arr,
        source: "bulk_json",
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/ran-exclusions"] });
      toast({ title: "Bulk import complete" });
      setBulkText("");
    },
    onError: (e: Error) => toast({ title: "Bulk import failed", description: e.message, variant: "destructive" }),
  });

  const csvMutation = useMutation({
    mutationFn: async () => {
      if (!selectedBrand) throw new Error("Pick a brand first");
      if (!csvFile) throw new Error("Choose a CSV file");
      const fd = new FormData();
      fd.append("brandId", selectedBrand);
      fd.append("file", csvFile);
      const res = await fetch("/api/coverage/ran-exclusions/bulk-csv", {
        method: "POST", credentials: "include", body: fd,
      });
      if (!res.ok) throw new Error(`Upload failed: ${res.status}`);
      return res.json();
    },
    onSuccess: (r: CsvImportResult) => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/ran-exclusions"] });
      toast({ title: "CSV imported", description: `Parsed ${r.rowsParsed ?? 0} rows` });
      setCsvFile(null);
    },
    onError: (e: Error) => toast({ title: "CSV import failed", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Radio className="h-4 w-4" /> RAN identifier exclusions
          </CardTitle>
          <CardDescription>
            Cell-level exclusions matched against incoming WNOC telemetry. LAC blocks groups of cells, Cell ID targets one tower sector.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-4">
          <div className="md:col-span-2">
            <Label>Brand</Label>
            <Select value={selectedBrand} onValueChange={setSelectedBrand}>
              <SelectTrigger><SelectValue placeholder="Pick a brand…" /></SelectTrigger>
              <SelectContent>
                {brands.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Type</Label>
            <Select value={filterType} onValueChange={setFilterType}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                <SelectItem value="lac">LAC</SelectItem>
                <SelectItem value="cell_id">Cell ID</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Category</Label>
            <Select value={filterCategory} onValueChange={setFilterCategory}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {Object.entries(CATEGORY_META).map(([k, m]) => (
                  <SelectItem key={k} value={k}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="md:col-span-4">
            <Label>Search identifier / reason</Label>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="e.g. 12345" />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Plus className="h-4 w-4" /> Add a single RAN exclusion</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-6">
          <div>
            <Label>Type</Label>
            <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v as RanIdentifierType })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="cell_id">Cell ID</SelectItem>
                <SelectItem value="lac">LAC</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Identifier</Label>
            <Input value={form.identifier} onChange={(e) => setForm({ ...form, identifier: e.target.value })} placeholder="12345" />
          </div>
          <div>
            <Label>MCC</Label>
            <Input value={form.mcc} onChange={(e) => setForm({ ...form, mcc: e.target.value })} />
          </div>
          <div>
            <Label>MNC</Label>
            <Input value={form.mnc} onChange={(e) => setForm({ ...form, mnc: e.target.value })} />
          </div>
          <div className="md:col-span-2">
            <Label>Category</Label>
            <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v as ExclusionCategory })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(CATEGORY_META).map(([k, m]) => (
                  <SelectItem key={k} value={k}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {form.category === "temporary_outage" && (
            <div className="md:col-span-2">
              <Label>Expires at</Label>
              <Input type="datetime-local" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} />
            </div>
          )}
          <div className="md:col-span-4">
            <Label>Reason</Label>
            <Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
          </div>
          <div className="md:col-span-6">
            <Button onClick={() => addMutation.mutate()} disabled={addMutation.isPending || !selectedBrand}>
              {addMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Plus className="h-4 w-4 mr-2" />}
              Add RAN exclusion
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2"><FileJson className="h-4 w-4" /> JSON bulk upload</CardTitle>
            <CardDescription>Array of RAN exclusion rows.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Textarea
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              className="font-mono text-xs min-h-[140px]"
              placeholder='[{"type":"cell_id","identifier":"12345","mcc":"310","mnc":"260","exclusionCategory":"brand_excluded"}]'
            />
            <Button onClick={() => bulkJsonMutation.mutate()} disabled={!bulkText.trim() || bulkJsonMutation.isPending}>
              {bulkJsonMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
              Import JSON
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2"><Upload className="h-4 w-4" /> CSV bulk upload</CardTitle>
            <CardDescription>
              Header row: <code className="text-xs">type,identifier,mcc,mnc,category,reason,expiresAt</code>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Input type="file" accept=".csv,text/csv" onChange={(e) => setCsvFile(e.target.files?.[0] ?? null)} />
            <Button onClick={() => csvMutation.mutate()} disabled={!csvFile || csvMutation.isPending}>
              {csvMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
              Import CSV
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Active RAN exclusions ({rows.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="py-6 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : !selectedBrand ? (
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>Pick a brand to load its RAN exclusions.</AlertDescription>
            </Alert>
          ) : rows.length === 0 ? (
            <div className="text-sm text-muted-foreground text-center py-6">No RAN exclusions yet.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Identifier</TableHead>
                  <TableHead>MCC/MNC</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const cat = CATEGORY_META[r.exclusionCategory];
                  // MCP-managed rows are owned by the brand's upstream feed
                  // and cannot be deleted from the WNOC console — server
                  // enforces this with a 409, here we just surface the
                  // affordance correctly.
                  const isMcpManaged = r.source === "mcp";
                  return (
                    <TableRow key={r.id} className="cursor-pointer hover:bg-muted/40" onClick={() => onOpenDetail("ran", r.id)}>
                      <TableCell><Badge variant="outline">{r.type === "lac" ? "LAC" : "Cell"}</Badge></TableCell>
                      <TableCell className="font-mono">{r.identifier}</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">{r.mcc}/{r.mnc}</TableCell>
                      <TableCell><Badge className={cat.chipClass}>{cat.label}</Badge></TableCell>
                      <TableCell>
                        {r.status === "active" ? (
                          <Badge className="bg-green-100 text-green-700">Active</Badge>
                        ) : r.status === "expired" ? (
                          <Badge variant="secondary">Expired</Badge>
                        ) : (
                          <Badge variant="outline">Removed</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {r.expiresAt ? format(new Date(r.expiresAt), "PPp") : r.isPermanent ? "Permanent" : "—"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {isMcpManaged ? (
                          <Badge variant="outline" className="text-[10px]">MCP</Badge>
                        ) : (
                          r.source || "—"
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isMcpManaged}
                            title={isMcpManaged ? "Managed by brand's MCP feed — edit upstream" : "Delete"}
                            onClick={(e) => { e.stopPropagation(); if (!isMcpManaged) deleteMutation.mutate(r.id); }}
                            className={isMcpManaged ? "text-muted-foreground cursor-not-allowed" : "text-red-500"}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                          <ChevronRight className="h-4 w-4 text-muted-foreground" />
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ReportingTab — KPI tiles + per-category counts + top rejected identifiers.
// Pulls from /api/coverage/reporting which returns the aggregate the storage
// module already builds. Stays read-only.
// ---------------------------------------------------------------------------
interface ReportingPayload {
  range: string;
  totals: {
    activeExclusions: number;
    rejectionsLast24h: number;
    rejectionsInRange: number;
    affectedDevicesInRange: number;
    mcpManagedExclusions: number;
  };
  byCategory: Record<string, { ranActive: number; hexActive: number }>;
  topRejected: Array<{
    ranExclusionId: string | null;
    coverageHexagonId: string | null;
    identifier: string | null;
    type: string | null;
    category: string | null;
    rejections: number;
  }>;
  series: Array<{ bucket: string; rejections: number }>;
}

export function ReportingTab({
  brands,
  initialBrandId,
  onOpenDetail,
}: {
  brands: BrandLite[];
  // Task #250 — pre-select brand when arriving via map deep-link.
  initialBrandId?: string | null;
  onOpenDetail: (kind: "ran" | "hex", id: string) => void;
}) {
  const [brandId, setBrandId] = useState<string>(initialBrandId || brands[0]?.id || "");
  const [range, setRange] = useState<ReportingRange>("7d");
  const { data, isLoading } = useQuery<ReportingPayload | undefined>({
    queryKey: ["/api/coverage/reporting", brandId, range],
    queryFn: async () => {
      if (!brandId) return undefined;
      const res = await fetch(`/api/coverage/reporting?brandId=${brandId}&range=${range}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load reporting");
      return res.json() as Promise<ReportingPayload>;
    },
    enabled: !!brandId,
  });

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <CardTitle className="text-base flex items-center gap-2"><BarChart3 className="h-4 w-4" /> Reporting</CardTitle>
            <CardDescription>Per-brand visibility into exclusions and how many sessions they're rejecting.</CardDescription>
          </div>
          <DemoReportButton reportKey="coverage-reporting" />
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          <div className="md:col-span-2">
            <Label>Brand</Label>
            <Select value={brandId} onValueChange={setBrandId}>
              <SelectTrigger><SelectValue placeholder="Pick a brand…" /></SelectTrigger>
              <SelectContent>
                {brands.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Range</Label>
            <Select value={range} onValueChange={(v) => setRange(v as ReportingRange)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="24h">Last 24 hours</SelectItem>
                <SelectItem value="7d">Last 7 days</SelectItem>
                <SelectItem value="30d">Last 30 days</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {!brandId ? (
        <Alert><AlertTriangle className="h-4 w-4" /><AlertDescription>Pick a brand to load reporting.</AlertDescription></Alert>
      ) : isLoading || !data ? (
        <div className="py-12 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-4">
            <KpiTile label="Active exclusions" value={data.totals.activeExclusions} />
            <KpiTile label="Rejections (24h)" value={data.totals.rejectionsLast24h} />
            <KpiTile label={`Rejections (${data.range})`} value={data.totals.rejectionsInRange} />
            <KpiTile label="MCP-managed" value={data.totals.mcpManagedExclusions} />
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">By category</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead>RAN exclusions</TableHead>
                    <TableHead>Geo hexagons</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Object.entries(CATEGORY_META).map(([k, m]) => {
                    const row = data.byCategory[k] ?? { ranActive: 0, hexActive: 0 };
                    return (
                      <TableRow key={k}>
                        <TableCell><Badge className={m.chipClass}>{m.label}</Badge></TableCell>
                        <TableCell className="font-mono">{row.ranActive}</TableCell>
                        <TableCell className="font-mono">{row.hexActive}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Top rejected identifiers</CardTitle>
              <CardDescription>Which exclusions are firing the most against live traffic.</CardDescription>
            </CardHeader>
            <CardContent>
              {data.topRejected.length === 0 ? (
                <div className="text-sm text-muted-foreground py-4">No rejection events recorded in the selected window.</div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Identifier</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead className="text-right">Rejections</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.topRejected.map((r, i) => (
                      <TableRow
                        key={i}
                        className={r.ranExclusionId || r.coverageHexagonId ? "cursor-pointer hover:bg-muted/40" : ""}
                        onClick={() => {
                          if (r.ranExclusionId) onOpenDetail("ran", r.ranExclusionId);
                          else if (r.coverageHexagonId) onOpenDetail("hex", r.coverageHexagonId);
                        }}
                      >
                        <TableCell className="font-mono">{r.identifier ?? "—"}</TableCell>
                        <TableCell>{r.type ?? "geo"}</TableCell>
                        <TableCell>
                          {r.category ? (
                            <Badge className={CATEGORY_META[r.category as keyof typeof CATEGORY_META]?.chipClass ?? ""}>
                              {CATEGORY_META[r.category as keyof typeof CATEGORY_META]?.label ?? r.category}
                            </Badge>
                          ) : "—"}
                        </TableCell>
                        <TableCell className="text-right font-mono">{r.rejections}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Rejections over time</CardTitle>
            </CardHeader>
            <CardContent>
              {data.series.length === 0 ? (
                <div className="text-sm text-muted-foreground py-4">No data.</div>
              ) : (
                <div className="grid grid-cols-12 gap-1 items-end h-32">
                  {(() => {
                    const max = Math.max(1, ...data.series.map((s) => s.rejections));
                    return data.series.slice(-24).map((s, i) => {
                      const h = Math.max(2, Math.round((s.rejections / max) * 100));
                      return (
                        <div key={i} className="flex flex-col items-center gap-1" title={`${s.bucket}: ${s.rejections}`}>
                          <div className="w-full bg-blue-500/70 rounded-t" style={{ height: `${h}%` }} />
                          <span className="text-[9px] text-muted-foreground truncate w-full text-center">
                            {s.bucket.slice(5, 13)}
                          </span>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function KpiTile({ label, value }: { label: string; value: number }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-2xl font-semibold mt-1">{value.toLocaleString()}</div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// ExclusionDetailDrawer — shadcn Sheet rendering the row + last 50 rejection
// events for either a hex or a RAN exclusion. Designed so callers just pass
// `{ kind, id }` and we fetch everything ourselves.
// ---------------------------------------------------------------------------
export function ExclusionDetailDrawer({
  kind,
  id,
  onClose,
}: {
  kind: "ran" | "hex" | null;
  id: string | null;
  onClose: () => void;
}) {
  const open = kind != null && id != null;
  const baseUrl = kind === "ran" ? `/api/coverage/exclusions/ran/${id}` : `/api/coverage/exclusions/hex/${id}`;

  const { data: row, isLoading: rowLoading } = useQuery<any>({
    queryKey: [baseUrl],
    queryFn: async () => {
      if (!open) return null;
      const res = await fetch(baseUrl, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load");
      return res.json();
    },
    enabled: !!open,
  });

  const { data: stats } = useQuery<any>({
    queryKey: [`${baseUrl}/rejection-stats`],
    queryFn: async () => {
      if (!open) return null;
      const res = await fetch(`${baseUrl}/rejection-stats`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    enabled: !!open,
  });

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Activity className="h-4 w-4" />
            {kind === "ran" ? "RAN exclusion detail" : "Coverage hex detail"}
          </SheetTitle>
          <SheetDescription>Rejection telemetry & metadata for this exclusion.</SheetDescription>
        </SheetHeader>

        <div className="mt-6 space-y-4">
          {rowLoading || !row ? (
            <div className="py-12 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 text-sm">
                {kind === "ran" ? (
                  <>
                    <Field k="Type" v={row.type === "lac" ? "LAC" : "Cell ID"} />
                    <Field k="Identifier" v={row.identifier} mono />
                    <Field k="MCC/MNC" v={`${row.mcc}/${row.mnc}`} mono />
                    <Field k="Status" v={row.status} />
                  </>
                ) : (
                  <>
                    <Field k="H3 index" v={row.h3Index} mono />
                    <Field k="Country" v={row.countryCode} />
                    <Field k="Status" v={row.coverageStatus} />
                    <Field k="Source" v={row.dataSource} />
                  </>
                )}
                <div className="col-span-2">
                  <Field
                    k="Category"
                    v={
                      <Badge className={CATEGORY_META[(row.exclusionCategory ?? row.derivedCategory) as keyof typeof CATEGORY_META]?.chipClass ?? ""}>
                        {CATEGORY_META[(row.exclusionCategory ?? row.derivedCategory) as keyof typeof CATEGORY_META]?.label ?? "—"}
                      </Badge>
                    }
                  />
                </div>
                {row.outageStartsAt && <Field k="Outage starts" v={format(new Date(row.outageStartsAt), "PPp")} />}
                {row.expiresAt && <Field k="Expires" v={format(new Date(row.expiresAt), "PPp")} />}
                {row.reason && <div className="col-span-2"><Field k="Reason" v={row.reason} /></div>}
                {row.externalRef && <div className="col-span-2"><Field k="External ref" v={row.externalRef} mono /></div>}
              </div>

              {kind === "ran" && row.nodeB && (
                <div className="border rounded-lg p-3 space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground">Node B</div>
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <Field k="Name" v={row.nodeB.name} />
                    <Field k="Vendor" v={row.nodeB.vendor ?? "—"} />
                    <Field k="Model" v={row.nodeB.model ?? "—"} />
                    <Field
                      k="Coords"
                      v={
                        row.nodeB.latitude != null && row.nodeB.longitude != null
                          ? `${Number(row.nodeB.latitude).toFixed(4)}, ${Number(row.nodeB.longitude).toFixed(4)}`
                          : "—"
                      }
                      mono
                    />
                  </div>
                  {Array.isArray(row.nodeB.technologies) && row.nodeB.technologies.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {row.nodeB.technologies.map((t: string) => (
                        <Badge key={t} variant="outline" className="text-[10px]">{t}</Badge>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="border rounded-lg p-3">
                <div className="text-xs font-semibold text-muted-foreground mb-2">Rejections</div>
                <div className="grid grid-cols-4 gap-3 text-center">
                  <div><div className="text-lg font-semibold">{stats?.last24h ?? 0}</div><div className="text-[10px] text-muted-foreground">24h</div></div>
                  <div><div className="text-lg font-semibold">{stats?.last7d ?? 0}</div><div className="text-[10px] text-muted-foreground">7d</div></div>
                  <div><div className="text-lg font-semibold">{stats?.last30d ?? 0}</div><div className="text-[10px] text-muted-foreground">30d</div></div>
                  <div>
                    <div className="text-lg font-semibold">{stats?.uniqueSubscribers ?? 0}</div>
                    <div className="text-[10px] text-muted-foreground">unique subs</div>
                  </div>
                </div>
                {Array.isArray(stats?.sparkline) && stats.sparkline.length > 0 && (
                  <Sparkline points={stats.sparkline} />
                )}
              </div>

              {Array.isArray(stats?.topReasons) && stats.topReasons.length > 0 && (
                <div className="border rounded-lg">
                  <div className="px-3 py-2 text-xs font-semibold text-muted-foreground border-b">Top reason codes</div>
                  <div className="divide-y">
                    {stats.topReasons.map((r: { reasonCode: string; count: number }) => (
                      <div key={r.reasonCode} className="px-3 py-2 text-xs flex items-center justify-between">
                        <span className="font-mono">{r.reasonCode}</span>
                        <span className="text-muted-foreground">{r.count}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {Array.isArray(stats?.recent) && stats.recent.length > 0 && (
                <div className="border rounded-lg">
                  <div className="px-3 py-2 text-xs font-semibold text-muted-foreground border-b">Recent events</div>
                  <div className="divide-y max-h-64 overflow-y-auto">
                    {stats.recent.slice(0, 25).map((e: { id: string; occurredAt: string; deviceId?: string | null; networkSessionId?: string | null }) => (
                      <div key={e.id} className="px-3 py-2 text-xs flex items-center justify-between">
                        <span className="font-mono text-muted-foreground">{format(new Date(e.occurredAt), "MMM d HH:mm:ss")}</span>
                        <span className="truncate">{e.deviceId ?? e.networkSessionId ?? "session"}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

// Tiny inline sparkline renderer — 24 hourly buckets of rejection counts.
// Pure SVG, no chart deps. Renders a horizontal polyline scaled to the
// container width so it slots inside the rejection panel.
function Sparkline({ points }: { points: Array<{ ts: string; count: number }> }) {
  if (points.length === 0) return null;
  const w = 240;
  const h = 28;
  const max = Math.max(1, ...points.map((p) => p.count));
  const step = points.length > 1 ? w / (points.length - 1) : w;
  const path = points
    .map((p, i) => {
      const x = i * step;
      const y = h - (p.count / max) * h;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 w-full h-7" preserveAspectRatio="none">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-blue-500" />
    </svg>
  );
}

function Field({ k, v, mono }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{k}</div>
      <div className={mono ? "font-mono text-xs break-all" : "text-sm"}>{v}</div>
    </div>
  );
}
