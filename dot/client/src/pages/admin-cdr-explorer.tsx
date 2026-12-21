import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { DemoReportButton } from "@/components/DemoReportButton";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Search, Download, AlertTriangle, CheckCircle2, Clock, Activity, FileSpreadsheet, RefreshCcw, ArrowLeft, Shield } from "lucide-react";

interface Cdr {
  id: string;
  externalId?: string | null;
  sourceChannel: string;
  cdrType: string;
  direction?: string | null;
  occurredAt: string;
  durationSeconds?: number | null;
  msisdn?: string | null;
  bPartyMsisdn?: string | null;
  brandId?: string | null;
  ratedAmount?: string | null;
  invoicedAmount?: string | null;
  currency?: string | null;
  status: string;
}

interface ReconBucket {
  brandId: string;
  cdrType: string;
  cdrCount: number;
  ratedTotal: number;
  invoicedTotal: number;
  unratedCount: number;
  suspectCount: number;
  deltaAmount: number;
}

interface Finding {
  id: string;
  findingType: string;
  severity: string;
  status: string;
  title: string;
  description?: string | null;
  brandId?: string | null;
  cdrCount: number;
  amountAtRisk: string;
  currency?: string | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  detectedAt: string;
  recurrenceCount: number;
  assignedTo?: string | null;
}

const SEVERITY_COLOR: Record<string, string> = {
  critical: "bg-red-100 text-red-800 border-red-200",
  high: "bg-orange-100 text-orange-800 border-orange-200",
  medium: "bg-amber-100 text-amber-800 border-amber-200",
  low: "bg-blue-100 text-blue-800 border-blue-200",
};

const STATUS_COLOR: Record<string, string> = {
  open: "bg-red-100 text-red-800",
  investigating: "bg-amber-100 text-amber-800",
  resolved: "bg-green-100 text-green-800",
  dismissed: "bg-gray-100 text-gray-700",
};

export default function AdminCdrExplorer() {
  const { toast } = useToast();
  const [tab, setTab] = useState("search");
  const [cpniAck, setCpniAck] = useState(false);

  return (
    <div className="min-h-screen bg-background">
      <div className="border-b bg-card">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
              <Link href="/admin"><a className="flex items-center gap-1 hover:text-foreground"><ArrowLeft className="h-3 w-3" />Admin</a></Link>
              <span>/</span>
              <span>CDR Explorer & Revenue Assurance</span>
            </div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Activity className="h-6 w-6 text-primary" />
              CDR Explorer & Revenue Assurance
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Search call detail records, reconcile billing, and manage leakage findings.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg border bg-muted/40">
              <Shield className={`h-4 w-4 ${cpniAck ? "text-amber-600" : "text-muted-foreground"}`} />
              <Label htmlFor="cpni-toggle" className="text-xs cursor-pointer">CPNI Acknowledged</Label>
              <Switch id="cpni-toggle" checked={cpniAck} onCheckedChange={(v) => {
                setCpniAck(v);
                if (v) toast({ title: "CPNI mode enabled", description: "Subscriber identifiers are now visible. This action is logged." });
              }} />
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-6 py-6">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="grid w-full grid-cols-3 max-w-2xl">
            <TabsTrigger value="search" data-testid="tab-search"><Search className="h-4 w-4 mr-1" />CDR Search</TabsTrigger>
            <TabsTrigger value="reconciliation" data-testid="tab-reconciliation"><FileSpreadsheet className="h-4 w-4 mr-1" />Reconciliation</TabsTrigger>
            <TabsTrigger value="leakage" data-testid="tab-leakage"><AlertTriangle className="h-4 w-4 mr-1" />Leakage</TabsTrigger>
          </TabsList>

          <TabsContent value="search" className="mt-6"><CdrSearchTab cpniAck={cpniAck} /></TabsContent>
          <TabsContent value="reconciliation" className="mt-6"><ReconciliationTab /></TabsContent>
          <TabsContent value="leakage" className="mt-6"><LeakageTab /></TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

function CdrSearchTab({ cpniAck }: { cpniAck: boolean }) {
  const { toast } = useToast();
  const [filters, setFilters] = useState({
    msisdn: "",
    cdrType: "all",
    status: "all",
    from: "",
    to: "",
  });
  const [submitted, setSubmitted] = useState<typeof filters | null>(null);

  const params = new URLSearchParams();
  if (submitted) {
    if (submitted.msisdn) params.set("msisdn", submitted.msisdn);
    if (submitted.cdrType !== "all") params.set("cdrType", submitted.cdrType);
    if (submitted.status !== "all") params.set("status", submitted.status);
    if (submitted.from) params.set("from", submitted.from);
    if (submitted.to) params.set("to", submitted.to);
  }
  if (cpniAck) params.set("cpni", "ack");

  const { data, isLoading, refetch } = useQuery<{ total: number; records: Cdr[] }>({
    queryKey: ["/api/cdr-explorer/search", params.toString()],
    queryFn: async () => {
      const res = await fetch(`/api/cdr-explorer/search?${params.toString()}`);
      if (!res.ok) throw new Error("search failed");
      return res.json();
    },
    enabled: !!submitted,
  });

  const handleExport = async () => {
    const url = `/api/cdr-explorer/export.csv?${params.toString()}`;
    const res = await fetch(url);
    if (res.status === 202) {
      const job = await res.json();
      toast({ title: "Export queued", description: `Job ${job.jobId} — ${job.total} rows.` });
      return;
    }
    if (!res.ok) {
      toast({ title: "Export failed", variant: "destructive" });
      return;
    }
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `cdrs-${Date.now()}.csv`;
    a.click();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Filters</CardTitle>
          <CardDescription>Search across voice, SMS, and data CDRs.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div>
              <Label className="text-xs">MSISDN</Label>
              <Input data-testid="input-msisdn" value={filters.msisdn} onChange={(e) => setFilters({ ...filters, msisdn: e.target.value })} placeholder="+1555..." />
            </div>
            <div>
              <Label className="text-xs">Type</Label>
              <Select value={filters.cdrType} onValueChange={(v) => setFilters({ ...filters, cdrType: v })}>
                <SelectTrigger data-testid="select-cdr-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="voice">Voice</SelectItem>
                  <SelectItem value="sms">SMS</SelectItem>
                  <SelectItem value="data">Data</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Status</Label>
              <Select value={filters.status} onValueChange={(v) => setFilters({ ...filters, status: v })}>
                <SelectTrigger data-testid="select-status"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="rated">Rated</SelectItem>
                  <SelectItem value="unrated">Unrated</SelectItem>
                  <SelectItem value="suspect">Suspect</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">From</Label>
              <Input type="datetime-local" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">To</Label>
              <Input type="datetime-local" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-4">
            <DemoReportButton reportKey="cdr-export" />
            <Button variant="outline" onClick={handleExport} disabled={!submitted} data-testid="button-export">
              <Download className="h-4 w-4 mr-1" />Export CSV
            </Button>
            <Button onClick={() => setSubmitted({ ...filters })} data-testid="button-search">
              <Search className="h-4 w-4 mr-1" />Search
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base">Results</CardTitle>
            <CardDescription>{data ? `${data.total} matching records` : "Run a search to view results"}</CardDescription>
          </div>
          {submitted && <Button variant="ghost" size="sm" onClick={() => refetch()}><RefreshCcw className="h-4 w-4" /></Button>}
        </CardHeader>
        <CardContent>
          {!submitted ? (
            <p className="text-sm text-muted-foreground py-8 text-center">No results yet.</p>
          ) : isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : !data?.records.length ? (
            <p className="text-sm text-muted-foreground py-8 text-center">No CDRs match your filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>MSISDN</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Brand</TableHead>
                    <TableHead>Rated</TableHead>
                    <TableHead>Invoiced</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.records.map((r) => (
                    <TableRow key={r.id} data-testid={`row-cdr-${r.id}`}>
                      <TableCell className="text-xs">{new Date(r.occurredAt).toLocaleString()}</TableCell>
                      <TableCell><Badge variant="outline" className="text-xs">{r.cdrType}</Badge></TableCell>
                      <TableCell className="font-mono text-xs">{r.msisdn || "—"}</TableCell>
                      <TableCell className="text-xs">{r.durationSeconds != null ? `${r.durationSeconds}s` : "—"}</TableCell>
                      <TableCell className="text-xs">{r.brandId || "—"}</TableCell>
                      <TableCell className="text-xs">{r.ratedAmount ?? "—"}</TableCell>
                      <TableCell className="text-xs">{r.invoicedAmount ?? "—"}</TableCell>
                      <TableCell>
                        <Badge className={r.status === "unrated" || r.status === "suspect" ? "bg-amber-100 text-amber-800" : r.status === "failed" ? "bg-red-100 text-red-800" : "bg-green-100 text-green-800"}>
                          {r.status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ReconciliationTab() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);

  const { data, isLoading } = useQuery<{ buckets: ReconBucket[]; windowStart: string; windowEnd: string }>({
    queryKey: ["/api/cdr-explorer/reconciliation", from, to],
    queryFn: async () => {
      const res = await fetch(`/api/cdr-explorer/reconciliation?${params.toString()}`);
      if (!res.ok) throw new Error("recon failed");
      return res.json();
    },
  });

  const totals = data?.buckets.reduce(
    (acc, b) => {
      acc.cdrCount += b.cdrCount;
      acc.ratedTotal += Number(b.ratedTotal) || 0;
      acc.invoicedTotal += Number(b.invoicedTotal) || 0;
      acc.delta += Number(b.deltaAmount) || 0;
      acc.unratedCount += b.unratedCount;
      return acc;
    },
    { cdrCount: 0, ratedTotal: 0, invoicedTotal: 0, delta: 0, unratedCount: 0 },
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Reconciliation Window</CardTitle></CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-3 items-end">
            <div><Label className="text-xs">From</Label><Input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><Label className="text-xs">To</Label><Input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          </div>
        </CardContent>
      </Card>

      {totals && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <SummaryCard label="CDR Count" value={totals.cdrCount.toLocaleString()} />
          <SummaryCard label="Rated Total" value={`$${totals.ratedTotal.toFixed(2)}`} />
          <SummaryCard label="Invoiced Total" value={`$${totals.invoicedTotal.toFixed(2)}`} />
          <SummaryCard label="Delta" value={`$${totals.delta.toFixed(2)}`} highlight={Math.abs(totals.delta) > 1} />
          <SummaryCard label="Unrated CDRs" value={totals.unratedCount.toLocaleString()} highlight={totals.unratedCount > 0} />
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">By Brand × Type</CardTitle>
          <CardDescription>{data ? `${new Date(data.windowStart).toLocaleDateString()} → ${new Date(data.windowEnd).toLocaleDateString()}` : ""}</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : !data?.buckets.length ? (
            <p className="text-sm text-muted-foreground py-8 text-center">No CDRs in this window.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Brand</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Count</TableHead>
                  <TableHead>Rated</TableHead>
                  <TableHead>Invoiced</TableHead>
                  <TableHead>Delta</TableHead>
                  <TableHead>Unrated</TableHead>
                  <TableHead>Suspect</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.buckets.map((b, i) => (
                  <TableRow key={i}>
                    <TableCell className="text-xs">{b.brandId}</TableCell>
                    <TableCell><Badge variant="outline" className="text-xs">{b.cdrType}</Badge></TableCell>
                    <TableCell className="text-xs">{b.cdrCount.toLocaleString()}</TableCell>
                    <TableCell className="text-xs">${Number(b.ratedTotal).toFixed(2)}</TableCell>
                    <TableCell className="text-xs">${Number(b.invoicedTotal).toFixed(2)}</TableCell>
                    <TableCell className={`text-xs ${Math.abs(b.deltaAmount) > 1 ? "text-amber-600 font-semibold" : ""}`}>${Number(b.deltaAmount).toFixed(2)}</TableCell>
                    <TableCell className="text-xs">{b.unratedCount}</TableCell>
                    <TableCell className="text-xs">{b.suspectCount}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function SummaryCard({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <Card>
      <CardContent className="pt-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className={`text-2xl font-bold ${highlight ? "text-amber-600" : ""}`}>{value}</div>
      </CardContent>
    </Card>
  );
}

function LeakageTab() {
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("open");
  const [selected, setSelected] = useState<Finding | null>(null);

  const params = new URLSearchParams();
  if (statusFilter !== "all") params.set("status", statusFilter);

  const { data, isLoading } = useQuery<Finding[]>({
    queryKey: ["/api/cdr-explorer/findings", statusFilter],
    queryFn: async () => {
      const res = await fetch(`/api/cdr-explorer/findings?${params.toString()}`);
      if (!res.ok) throw new Error("load failed");
      return res.json();
    },
  });

  const runMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/cdr-explorer/run-leakage-detection"),
    onSuccess: async (res) => {
      const data = await res.json();
      toast({ title: "Detector ran", description: `${data.findingsCreated} new, ${data.findingsUpdated} updated.` });
      queryClient.invalidateQueries({ queryKey: ["/api/cdr-explorer/findings"] });
    },
    onError: () => toast({ title: "Failed to run detector", variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Label className="text-xs">Status:</Label>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-40" data-testid="select-finding-status"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="investigating">Investigating</SelectItem>
              <SelectItem value="resolved">Resolved</SelectItem>
              <SelectItem value="dismissed">Dismissed</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button onClick={() => runMutation.mutate()} disabled={runMutation.isPending} data-testid="button-run-detector">
          <RefreshCcw className={`h-4 w-4 mr-1 ${runMutation.isPending ? "animate-spin" : ""}`} />
          Run Detector
        </Button>
      </div>

      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : !data?.length ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">
          <CheckCircle2 className="h-8 w-8 mx-auto mb-2 text-green-500" />
          No findings — billing looks clean for the selected window.
        </CardContent></Card>
      ) : (
        <div className="grid gap-3">
          {data.map((f) => (
            <Card key={f.id} className="cursor-pointer hover:border-primary transition-colors" onClick={() => setSelected(f)} data-testid={`card-finding-${f.id}`}>
              <CardContent className="pt-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <Badge className={SEVERITY_COLOR[f.severity] || "bg-gray-100"}>{f.severity}</Badge>
                      <Badge className={STATUS_COLOR[f.status]}>{f.status}</Badge>
                      <Badge variant="outline" className="text-xs">{f.findingType}</Badge>
                      {f.recurrenceCount > 1 && <Badge variant="outline" className="text-xs">×{f.recurrenceCount}</Badge>}
                    </div>
                    <h3 className="font-semibold text-sm">{f.title}</h3>
                    {f.description && <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{f.description}</p>}
                    <div className="flex items-center gap-4 text-xs text-muted-foreground mt-2">
                      <span><Clock className="h-3 w-3 inline mr-1" />{new Date(f.detectedAt).toLocaleString()}</span>
                      <span>CDRs: {f.cdrCount}</span>
                      <span>At risk: ${Number(f.amountAtRisk).toFixed(2)}</span>
                      {f.brandId && <span>Brand: {f.brandId}</span>}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {selected && <FindingDialog finding={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

function FindingDialog({ finding, onClose }: { finding: Finding; onClose: () => void }) {
  const { toast } = useToast();
  const [comment, setComment] = useState("");
  const [resolveNotes, setResolveNotes] = useState("");

  const { data } = useQuery<{ finding: Finding; comments: Array<{ id: string; action: string; body: string; createdAt: string; authorId?: string }> }>({
    queryKey: ["/api/cdr-explorer/findings", finding.id, "detail"],
    queryFn: async () => {
      const res = await fetch(`/api/cdr-explorer/findings/${finding.id}`);
      if (!res.ok) throw new Error("load failed");
      return res.json();
    },
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/cdr-explorer/findings"] });
  };

  const commentMut = useMutation({
    mutationFn: (body: string) => apiRequest("POST", `/api/cdr-explorer/findings/${finding.id}/comment`, { body }),
    onSuccess: () => { setComment(""); invalidate(); toast({ title: "Comment added" }); },
  });

  const resolveMut = useMutation({
    mutationFn: (notes: string) => apiRequest("POST", `/api/cdr-explorer/findings/${finding.id}/resolve`, { notes }),
    onSuccess: () => { invalidate(); onClose(); toast({ title: "Finding resolved" }); },
  });

  const dismissMut = useMutation({
    mutationFn: () => apiRequest("POST", `/api/cdr-explorer/findings/${finding.id}/dismiss`, {}),
    onSuccess: () => { invalidate(); onClose(); toast({ title: "Finding dismissed" }); },
  });

  const assignSelfMut = useMutation({
    mutationFn: () => apiRequest("POST", `/api/cdr-explorer/findings/${finding.id}/assign`, { assignedTo: "me" }),
    onSuccess: () => { invalidate(); toast({ title: "Assigned" }); },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <Badge className={SEVERITY_COLOR[finding.severity]}>{finding.severity}</Badge>
            <Badge className={STATUS_COLOR[finding.status]}>{finding.status}</Badge>
            <Badge variant="outline">{finding.findingType}</Badge>
          </div>
          <DialogTitle>{finding.title}</DialogTitle>
          <DialogDescription>{finding.description}</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3 text-sm">
          <div><span className="text-muted-foreground">CDRs:</span> {finding.cdrCount}</div>
          <div><span className="text-muted-foreground">Amount at risk:</span> ${Number(finding.amountAtRisk).toFixed(2)}</div>
          <div><span className="text-muted-foreground">Detected:</span> {new Date(finding.detectedAt).toLocaleString()}</div>
          <div><span className="text-muted-foreground">Recurrence:</span> ×{finding.recurrenceCount}</div>
        </div>

        <div className="space-y-2 mt-4">
          <h4 className="text-sm font-semibold">Activity</h4>
          <div className="space-y-2 max-h-48 overflow-y-auto border rounded-lg p-3 bg-muted/20">
            {(data?.comments || []).length === 0 && <p className="text-xs text-muted-foreground">No activity yet.</p>}
            {data?.comments.map((c) => (
              <div key={c.id} className="text-xs border-b last:border-b-0 pb-1.5">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Badge variant="outline" className="text-[9px]">{c.action}</Badge>
                  <span>{new Date(c.createdAt).toLocaleString()}</span>
                </div>
                {c.body && <p className="mt-0.5">{c.body}</p>}
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <Textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add comment..." rows={2} />
            <Button onClick={() => commentMut.mutate(comment)} disabled={!comment.trim() || commentMut.isPending}>Post</Button>
          </div>
        </div>

        <div className="space-y-2 mt-2">
          <Label className="text-xs">Resolution notes</Label>
          <Textarea value={resolveNotes} onChange={(e) => setResolveNotes(e.target.value)} placeholder="Why is this resolved?" rows={2} />
        </div>

        <DialogFooter className="gap-2 flex-wrap">
          <Button variant="outline" onClick={() => assignSelfMut.mutate()} disabled={assignSelfMut.isPending}>Assign to me</Button>
          <Button variant="outline" onClick={() => dismissMut.mutate()} disabled={dismissMut.isPending}>Dismiss</Button>
          <Button onClick={() => resolveMut.mutate(resolveNotes)} disabled={resolveMut.isPending} data-testid="button-resolve">Resolve</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
