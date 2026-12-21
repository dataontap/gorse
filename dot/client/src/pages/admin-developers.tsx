import { DeveloperReadme } from "@/components/developer-readme";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { queryClient } from "@/lib/queryClient";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TmfApiOverview } from "@/components/tmf-api-overview";
import {
  ArrowLeft,
  Plus,
  Trash2,
  Edit,
  Loader2,
  Save,
  Key,
  Code,
  BookOpen,
  ExternalLink,
  FileText,
  CheckCircle2,
  XCircle,
  Clock,
  ClipboardList,
  Shield,
  Copy,
  Check,
  Rocket,
  Users,
  Landmark,
  Wifi,
  Headphones,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Package,
  Tag,
  Search,
  Download,
  ListChecks,
  Activity,
  Smartphone,
  Workflow,
  Info,
  Play,
  GraduationCap,
  Compass,
  CreditCard,
  GitBranch,
  GitCommit,
  GitFork,
  Rocket as RocketIcon,
  Flame,
  Star as StarIcon,
  Calendar,
  TrendingUp,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { useLanguage } from "@/components/LanguageProvider";
import {
  CodeDeploymentsView as SharedCodeDeploymentsView,
} from "@/components/code-deployments-view";

interface Brand {
  id: string;
  name: string;
  status: string | null;
}

type ApiEnvironment = "dev" | "staging" | "sandbox" | "production";

const ENV_CONFIG: Record<ApiEnvironment, { label: string; color: string; bgColor: string; borderColor: string; dotColor: string }> = {
  dev: { label: "Dev", color: "text-sky-700 dark:text-sky-400", bgColor: "bg-sky-50 dark:bg-sky-950/30", borderColor: "border-sky-200 dark:border-sky-800", dotColor: "bg-sky-500" },
  staging: { label: "Staging", color: "text-amber-700 dark:text-amber-400", bgColor: "bg-amber-50 dark:bg-amber-950/30", borderColor: "border-amber-200 dark:border-amber-800", dotColor: "bg-amber-500" },
  sandbox: { label: "Sandbox", color: "text-violet-700 dark:text-violet-400", bgColor: "bg-violet-50 dark:bg-violet-950/30", borderColor: "border-violet-200 dark:border-violet-800", dotColor: "bg-violet-500" },
  production: { label: "Production", color: "text-red-700 dark:text-red-400", bgColor: "bg-red-50 dark:bg-red-950/30", borderColor: "border-red-200 dark:border-red-800", dotColor: "bg-red-500" },
};

interface ApiKeyConfig {
  id: string;
  brandId: string;
  brandName: string;
  environment: ApiEnvironment;
  clientId: string;
  clientSecret: string;
  apiKey: string;
  authToken: string;
  createdAt: string;
  updatedAt: string;
}

interface TestCase {
  id: string;
  category: string;
  name: string;
  endpoint: string;
  method: string;
  expectedResult: string;
  status: "not_tested" | "pass" | "fail";
  lastTestedAt: string | null;
  testerNotes: string;
}

interface TestChecklist {
  id: string;
  brandId: string;
  brandName: string;
  createdAt: string;
  testCases: TestCase[];
}

function ApiReferenceTab() {
  const { data, isLoading } = useQuery<{ content: string }>({
    queryKey: ["/api/admin/developer/docs/api-reference"],
  });

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
          <span className="ml-2 text-muted-foreground">Loading API reference...</span>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <BookOpen className="h-5 w-5 text-blue-500" />
              Partner Developer Section
            </CardTitle>
            <CardDescription className="mt-1">
              Non-public API reference for Dot partner integration. Admin-only access.
            </CardDescription>
          </div>
          <Badge variant="secondary">
            <Shield className="h-3 w-3 mr-1" />
            Internal
          </Badge>
        </div>
      </CardHeader>
      <CardContent>
        <MarkdownRenderer content={data?.content || ""} />
      </CardContent>
    </Card>
  );
}

function QuickstartTab() {
  const { data, isLoading } = useQuery<{ content: string }>({
    queryKey: ["/api/admin/developer/docs/quickstart"],
  });

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-green-500" />
          <span className="ml-2 text-muted-foreground">Loading quickstart guide...</span>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Code className="h-5 w-5 text-green-500" />
              Dot API Quickstart Guide
            </CardTitle>
            <CardDescription className="mt-1">
              Provision an eSIM, assign a plan, then read remaining plan data with balance, label, and freshness guidance.
            </CardDescription>
          </div>
          <Badge variant="secondary">
            <Shield className="h-3 w-3 mr-1" />
            Internal
          </Badge>
        </div>
      </CardHeader>
      <CardContent>
        <MarkdownRenderer content={data?.content || ""} />
      </CardContent>
    </Card>
  );
}

interface OxioSpecMeta {
  id: string;
  label: string;
  blurb: string;
  title: string;
  version: string;
  pathCount: number;
  servers: string[];
  swaggerUrl: string;
  specUrl: string;
}

function OxioApiSpecsTab() {
  const { data, isLoading } = useQuery<{ specs: OxioSpecMeta[] }>({
    queryKey: ["/api/admin/developer/docs/oxio-specs"],
  });

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
          <span className="ml-2 text-muted-foreground">Loading Dot API specs...</span>
        </CardContent>
      </Card>
    );
  }

  const specs = data?.specs || [];

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-orange-500" />
              Dot API Specifications
            </CardTitle>
            <CardDescription className="mt-1">
              OpenAPI 3.0 specs for the Dot BrandVNO platform, part of the Dot configuration. Each opens its own interactive Swagger explorer.
            </CardDescription>
          </div>
          <Badge variant="secondary">
            <Shield className="h-3 w-3 mr-1" />
            Internal
          </Badge>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid gap-4 md:grid-cols-3">
          {specs.map((spec) => (
            <Card key={spec.id} className="border-2 border-dashed" data-testid={`card-oxio-spec-${spec.id}`}>
              <CardContent className="p-6 flex flex-col h-full">
                <div className="flex items-start justify-between gap-2 mb-2">
                  <h3 className="font-semibold text-foreground">{spec.label}</h3>
                  {spec.version && <Badge variant="outline">v{spec.version}</Badge>}
                </div>
                <p className="text-sm text-muted-foreground mb-3">{spec.blurb}</p>
                <p className="text-xs text-muted-foreground mb-4">{spec.pathCount} endpoints</p>
                <div className="mt-auto flex flex-col gap-2">
                  <a href={spec.swaggerUrl} target="_blank" rel="noopener noreferrer">
                    <Button variant="outline" className="w-full" data-testid={`button-oxio-spec-swagger-${spec.id}`}>
                      <ExternalLink className="h-4 w-4 mr-2" />
                      Open Swagger UI
                    </Button>
                  </a>
                  <a href={spec.specUrl} target="_blank" rel="noopener noreferrer">
                    <Button variant="ghost" className="w-full" data-testid={`button-oxio-spec-json-${spec.id}`}>
                      <Code className="h-4 w-4 mr-2" />
                      View JSON
                    </Button>
                  </a>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

interface AuditEntry {
  method: string;
  path: string;
  auth: string[];
  authLabel: string;
  source: string;
  capability: string;
  description: string;
  status: "documented" | "partial" | "undocumented" | "stale";
  matchedRefs: string[];
  notes: string;
}

interface AuditSummary {
  totalRoutes: number;
  documented: number;
  partial: number;
  undocumented: number;
  staleRefs: number;
  totalReadmeRefs: number;
  generatedAt: string;
}

interface AuditReport {
  summary: AuditSummary;
  entries: AuditEntry[];
  staleEntries: AuditEntry[];
  capabilities: string[];
  authLabels: string[];
  prefixes: string[];
}

function statusBadgeVariant(status: AuditEntry["status"]) {
  switch (status) {
    case "documented":
      return { label: "Documented", className: "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800" };
    case "partial":
      return { label: "Partial", className: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800" };
    case "undocumented":
      return { label: "Undocumented", className: "bg-red-100 text-red-800 border-red-300 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800" };
    case "stale":
      return { label: "Stale doc", className: "bg-purple-100 text-purple-800 border-purple-300 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800" };
  }
}

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function entriesToCsv(entries: AuditEntry[]): string {
  const header = ["Method", "Path", "Auth", "Source", "Capability", "Status", "Description", "Notes", "ReadmeRefs"];
  const rows = entries.map((e) => [
    e.method,
    e.path,
    e.authLabel,
    e.source,
    e.capability,
    e.status,
    e.description,
    e.notes,
    e.matchedRefs.join(" | "),
  ]);
  return [header, ...rows].map((row) => row.map((c) => csvEscape(String(c ?? ""))).join(",")).join("\n");
}

function ApiAuditTab() {
  const { data, isLoading, error, refetch, isFetching } = useQuery<AuditReport>({
    queryKey: ["/api/admin/api-audit/report"],
  });
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [authFilter, setAuthFilter] = useState<string>("all");
  const [prefixFilter, setPrefixFilter] = useState<string>("all");
  const [capabilityFilter, setCapabilityFilter] = useState<string>("all");

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
          <span className="ml-2 text-muted-foreground">Auditing API endpoints…</span>
        </CardContent>
      </Card>
    );
  }

  if (error || !data) {
    return (
      <Card>
        <CardContent className="py-8">
          <div className="flex items-center gap-2 text-red-600">
            <AlertTriangle className="h-5 w-5" />
            <span>Failed to load API audit report.</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  const allEntries: AuditEntry[] = [...data.entries, ...data.staleEntries];

  const filtered = allEntries.filter((entry) => {
    if (statusFilter !== "all" && entry.status !== statusFilter) return false;
    if (authFilter !== "all" && entry.authLabel !== authFilter) return false;
    if (capabilityFilter !== "all" && entry.capability !== capabilityFilter) return false;
    if (prefixFilter !== "all") {
      if (!entry.path.startsWith(prefixFilter)) return false;
    }
    if (search) {
      const q = search.toLowerCase();
      const hay = `${entry.method} ${entry.path} ${entry.source} ${entry.capability} ${entry.description} ${entry.notes} ${entry.matchedRefs.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const handleExportCsv = () => {
    const csv = entriesToCsv(filtered);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `api-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast({ title: "CSV exported", description: `${filtered.length} row(s) exported.` });
  };

  const handleDownloadMarkdown = async () => {
    try {
      const res = await fetch("/api/admin/api-audit/report?format=markdown", {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const md = await res.text();
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "api-audit.md";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast({ title: "Markdown report downloaded", description: "Save as docs/api-audit.md to commit." });
    } catch (err: any) {
      toast({ title: "Download failed", description: err.message, variant: "destructive" });
    }
  };

  const summary = data.summary;
  const summaryCards: Array<{ label: string; value: number; icon: JSX.Element; tone: string }> = [
    { label: "Total routes", value: summary.totalRoutes, icon: <ListChecks className="h-4 w-4" />, tone: "text-foreground" },
    { label: "Documented", value: summary.documented, icon: <CheckCircle2 className="h-4 w-4" />, tone: "text-emerald-600 dark:text-emerald-400" },
    { label: "Partial", value: summary.partial, icon: <AlertTriangle className="h-4 w-4" />, tone: "text-amber-600 dark:text-amber-400" },
    { label: "Undocumented", value: summary.undocumented, icon: <XCircle className="h-4 w-4" />, tone: "text-red-600 dark:text-red-400" },
    { label: "Stale README refs", value: summary.staleRefs, icon: <FileText className="h-4 w-4" />, tone: "text-purple-600 dark:text-purple-400" },
    { label: "README references", value: summary.totalReadmeRefs, icon: <BookOpen className="h-4 w-4" />, tone: "text-indigo-600 dark:text-indigo-400" },
  ];

  return (
    <Card data-testid="card-api-audit">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ListChecks className="h-5 w-5 text-indigo-500" />
              API Audit
            </CardTitle>
            <CardDescription className="mt-1">
              Live inventory of every backend route compared against <code>README.md</code>.
              Generated: {new Date(summary.generatedAt).toLocaleString()}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching} data-testid="button-refresh-audit">
              {isFetching ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Loader2 className="h-4 w-4 mr-1 hidden" />}
              Refresh
            </Button>
            <Button variant="outline" size="sm" onClick={handleExportCsv} data-testid="button-export-csv">
              <Download className="h-4 w-4 mr-1" />
              Export audit (CSV)
            </Button>
            <Button variant="outline" size="sm" onClick={handleDownloadMarkdown} data-testid="button-download-markdown">
              <FileText className="h-4 w-4 mr-1" />
              Export audit (Markdown)
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3" data-testid="audit-summary">
          {summaryCards.map((card) => (
            <div key={card.label} className="rounded-md border bg-muted/30 p-3">
              <div className={`flex items-center gap-2 text-xs font-medium ${card.tone}`}>
                {card.icon}
                {card.label}
              </div>
              <div className="text-2xl font-semibold mt-1 text-foreground">{card.value}</div>
            </div>
          ))}
        </div>

        <div className="grid gap-3 md:grid-cols-5">
          <div className="md:col-span-2">
            <Label htmlFor="audit-search" className="text-xs">Search</Label>
            <div className="relative">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                id="audit-search"
                placeholder="Search path, source, capability…"
                className="pl-8"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                data-testid="input-audit-search"
              />
            </div>
          </div>
          <div>
            <Label htmlFor="audit-status" className="text-xs">Status</Label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger id="audit-status" data-testid="select-audit-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="documented">Documented</SelectItem>
                <SelectItem value="partial">Partial</SelectItem>
                <SelectItem value="undocumented">Undocumented</SelectItem>
                <SelectItem value="stale">Stale doc</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="audit-auth" className="text-xs">Auth</Label>
            <Select value={authFilter} onValueChange={setAuthFilter}>
              <SelectTrigger id="audit-auth" data-testid="select-audit-auth">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All auth</SelectItem>
                {data.authLabels.map((a) => (
                  <SelectItem key={a} value={a}>{a}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="audit-prefix" className="text-xs">Prefix</Label>
            <Select value={prefixFilter} onValueChange={setPrefixFilter}>
              <SelectTrigger id="audit-prefix" data-testid="select-audit-prefix">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All prefixes</SelectItem>
                {data.prefixes.map((p) => (
                  <SelectItem key={p} value={p}>{p}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-5">
          <div className="md:col-span-5">
            <Label htmlFor="audit-capability" className="text-xs">Capability area</Label>
            <Select value={capabilityFilter} onValueChange={setCapabilityFilter}>
              <SelectTrigger id="audit-capability" data-testid="select-audit-capability">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All capability areas</SelectItem>
                {data.capabilities.map((c) => (
                  <SelectItem key={c} value={c}>{c}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="text-xs text-muted-foreground" data-testid="audit-filtered-count">
          Showing {filtered.length} of {allEntries.length} entries
        </div>

        <div className="rounded-md border overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-20">Method</TableHead>
                <TableHead>Path</TableHead>
                <TableHead className="w-28">Auth</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Capability</TableHead>
                <TableHead className="w-32">Status</TableHead>
                <TableHead>README refs</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center py-8 text-muted-foreground">
                    No entries match the current filters.
                  </TableCell>
                </TableRow>
              ) : filtered.map((entry, idx) => {
                const badge = statusBadgeVariant(entry.status);
                return (
                  <TableRow key={`${entry.method}-${entry.path}-${idx}`} data-testid={`audit-row-${idx}`}>
                    <TableCell><Badge variant="outline" className="font-mono text-xs">{entry.method}</Badge></TableCell>
                    <TableCell><code className="text-xs">{entry.path}</code></TableCell>
                    <TableCell><Badge variant="secondary" className="text-xs">{entry.authLabel}</Badge></TableCell>
                    <TableCell className="text-xs text-muted-foreground">{entry.source}</TableCell>
                    <TableCell className="text-xs max-w-xs truncate" title={entry.description} data-testid={`audit-description-${idx}`}>
                      {entry.description}
                    </TableCell>
                    <TableCell className="text-xs">{entry.capability}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-xs ${badge.className}`}>{badge.label}</Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {entry.matchedRefs.length === 0 ? (
                        <span className="italic">{entry.notes || "—"}</span>
                      ) : (
                        <div className="space-y-1">
                          {entry.matchedRefs.map((r, i) => (
                            <div key={i} className="font-mono">{r}</div>
                          ))}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.trim().split("\n");
  const elements: JSX.Element[] = [];

  let inCodeBlock = false;
  let codeContent: string[] = [];
  let codeLanguage = "";
  let inTable = false;
  let tableRows: string[][] = [];
  let tableKey = 0;

  const flushTable = () => {
    if (tableRows.length > 0) {
      const headerRow = tableRows[0];
      const dataRows = tableRows.slice(2);
      elements.push(
        <div key={`table-${tableKey++}`} className="overflow-x-auto my-4">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-border">
                {headerRow.map((cell, i) => (
                  <th key={i} className="text-left p-2 font-semibold text-foreground bg-muted/50">{cell.trim()}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dataRows.map((row, ri) => (
                <tr key={ri} className="border-b border-border/50">
                  {row.map((cell, ci) => (
                    <td key={ci} className="p-2 text-muted-foreground">
                      {cell.trim().startsWith("`") ? (
                        <code className="px-1.5 py-0.5 bg-muted rounded text-xs font-mono">{cell.trim().replace(/`/g, "")}</code>
                      ) : cell.trim()}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      tableRows = [];
      inTable = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith("```")) {
      if (inCodeBlock) {
        elements.push(
          <pre key={`code-${i}`} className="bg-slate-900 dark:bg-slate-950 text-green-400 p-4 rounded-lg overflow-x-auto my-3 text-sm font-mono">
            <code>{codeContent.join("\n")}</code>
          </pre>
        );
        codeContent = [];
        inCodeBlock = false;
      } else {
        flushTable();
        inCodeBlock = true;
        codeLanguage = line.slice(3).trim();
      }
      continue;
    }

    if (inCodeBlock) {
      codeContent.push(line);
      continue;
    }

    if (line.startsWith("|")) {
      if (!inTable) {
        flushTable();
        inTable = true;
      }
      tableRows.push(line.split("|").filter((_, idx, arr) => idx > 0 && idx < arr.length - 1));
      continue;
    } else if (inTable) {
      flushTable();
    }

    if (line.startsWith("## ")) {
      elements.push(<h2 key={i} className="text-2xl font-bold text-foreground mt-8 mb-4">{line.slice(3)}</h2>);
    } else if (line.startsWith("### ")) {
      elements.push(<h3 key={i} className="text-xl font-semibold text-foreground mt-6 mb-3">{line.slice(4)}</h3>);
    } else if (line.startsWith("#### ")) {
      elements.push(<h4 key={i} className="text-lg font-medium text-foreground mt-4 mb-2">{line.slice(5)}</h4>);
    } else if (line.startsWith("---")) {
      elements.push(<Separator key={i} className="my-6" />);
    } else if (line.startsWith("> ")) {
      elements.push(
        <div key={i} className="border-l-4 border-blue-500 bg-blue-50 dark:bg-blue-950/30 p-3 my-3 text-sm text-muted-foreground">
          {line.slice(2)}
        </div>
      );
    } else if (line.startsWith("- [ ] ")) {
      elements.push(
        <div key={i} className="flex items-center gap-2 py-1">
          <div className="w-4 h-4 border rounded border-muted-foreground" />
          <span className="text-sm text-muted-foreground">{line.slice(6)}</span>
        </div>
      );
    } else if (line.startsWith("- ")) {
      const text = line.slice(2);
      elements.push(
        <div key={i} className="flex items-start gap-2 py-0.5 ml-4">
          <span className="text-muted-foreground mt-1.5">•</span>
          <span className="text-sm text-muted-foreground">{renderInline(text)}</span>
        </div>
      );
    } else if (line.trim() === "") {
      continue;
    } else {
      elements.push(<p key={i} className="text-sm text-muted-foreground leading-relaxed my-2">{renderInline(line)}</p>);
    }
  }

  flushTable();

  return <div className="space-y-0">{elements}</div>;
}

function renderInline(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/);
  return parts.map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={i} className="px-1.5 py-0.5 bg-muted rounded text-xs font-mono">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={i} className="font-semibold text-foreground">{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

function ApiKeyConfigSection({ brands }: { brands: Brand[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<ApiKeyConfig | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    brandId: "",
    environment: "dev" as ApiEnvironment,
    clientId: "",
    clientSecret: "",
    apiKey: "",
    authToken: "",
  });

  const { data: apiKeys = [], isLoading } = useQuery<ApiKeyConfig[]>({
    queryKey: ["/api/admin/developer/api-keys"],
  });

  const createMutation = useMutation({
    mutationFn: (data: typeof formData) => apiRequest("POST", "/api/admin/developer/api-keys", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/api-keys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/oxio-brand-id"] });
      setShowAdd(false);
      resetForm();
      toast({ title: "Saved", description: "API credentials saved successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to save credentials", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: typeof formData }) =>
      apiRequest("PUT", `/api/admin/developer/api-keys/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/api-keys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/oxio-brand-id"] });
      setEditing(null);
      resetForm();
      toast({ title: "Updated", description: "API credentials updated." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to update credentials", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/developer/api-keys/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/api-keys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/oxio-brand-id"] });
      toast({ title: "Deleted", description: "API credentials removed." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to delete credentials", variant: "destructive" });
    },
  });

  const resetForm = () => {
    setFormData({ brandId: "", environment: "dev", clientId: "", clientSecret: "", apiKey: "", authToken: "" });
  };

  const handleSubmit = () => {
    if (!formData.brandId) {
      toast({ title: "Error", description: "Please select a brand", variant: "destructive" });
      return;
    }
    if (editing) {
      updateMutation.mutate({ id: editing.id, data: formData });
    } else {
      createMutation.mutate(formData);
    }
  };

  const startEdit = (key: ApiKeyConfig) => {
    setFormData({
      brandId: key.brandId,
      environment: key.environment,
      clientId: key.clientId,
      clientSecret: "",
      apiKey: "",
      authToken: "",
    });
    setEditing(key);
  };

  const copyToClipboard = (text: string, fieldId: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(fieldId);
    setTimeout(() => setCopiedField(null), 2000);
  };


  const isFormOpen = showAdd || editing !== null;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <Key className="h-5 w-5 text-amber-500" />
            API Key Configuration
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            API keys are generated by users themselves. Store and manage Dot credentials per brand across Dev, Staging, and Production environments.
          </p>
        </div>
        <Button size="sm" onClick={() => { resetForm(); setShowAdd(true); }} disabled={brands.length === 0}>
          <Plus className="h-4 w-4 mr-1" />
          Add Credentials
        </Button>
      </div>

      <Dialog open={isFormOpen} onOpenChange={(open) => { if (!open) { setShowAdd(false); setEditing(null); resetForm(); } }}>
        <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit API Credentials" : "Add API Credentials"}</DialogTitle>
            <DialogDescription>
              Configure Dot API credentials for a brand. Both OAuth (client_id/secret) and Basic Auth (api_key/auth_token) are supported.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Brand</Label>
              <Select value={formData.brandId} onValueChange={(v) => setFormData(prev => ({ ...prev, brandId: v }))}>
                <SelectTrigger><SelectValue placeholder="Select a brand" /></SelectTrigger>
                <SelectContent>
                  {brands.map(b => (
                    <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Environment</Label>
              <Select value={formData.environment} onValueChange={(v: ApiEnvironment) => setFormData(prev => ({ ...prev, environment: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.entries(ENV_CONFIG) as [ApiEnvironment, typeof ENV_CONFIG[ApiEnvironment]][]).map(([value, config]) => (
                    <SelectItem key={value} value={value}>
                      <span className="flex items-center gap-2">
                        <span className={`inline-block h-2 w-2 rounded-full ${config.dotColor}`} />
                        {config.label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Separator />
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">OAuth 2.0 Credentials</p>
            <div>
              <Label>Client ID</Label>
              <Input value={formData.clientId} onChange={(e) => setFormData(prev => ({ ...prev, clientId: e.target.value }))} placeholder="e.g. oxio_client_abc123" />
            </div>
            <div>
              <Label>Client Secret</Label>
              <Input type="password" value={formData.clientSecret} onChange={(e) => setFormData(prev => ({ ...prev, clientSecret: e.target.value }))} placeholder={editing ? "Leave blank to keep current secret" : "e.g. oxio_secret_xyz789"} />
            </div>
            <Separator />
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Basic Auth Credentials (v2/v3 Quickstart)</p>
            <div>
              <Label>API Key</Label>
              <Input type="password" value={formData.apiKey} onChange={(e) => setFormData(prev => ({ ...prev, apiKey: e.target.value }))} placeholder={editing ? "Leave blank to keep current key" : "API key (username)"} />
            </div>
            <div>
              <Label>Auth Token</Label>
              <Input type="password" value={formData.authToken} onChange={(e) => setFormData(prev => ({ ...prev, authToken: e.target.value }))} placeholder={editing ? "Leave blank to keep current token" : "Auth token (password)"} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowAdd(false); setEditing(null); resetForm(); }}>Cancel</Button>
            <Button onClick={handleSubmit} disabled={createMutation.isPending || updateMutation.isPending}>
              {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              <Save className="h-4 w-4 mr-1" />
              {editing ? "Update" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-amber-500" />
        </div>
      ) : apiKeys.length === 0 ? (
        <Card>
          <CardContent className="text-center py-8">
            <Key className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
            <p className="font-medium text-foreground">No API credentials configured</p>
            <p className="text-sm text-muted-foreground mt-1">Add Dot API credentials for each brand to enable test execution.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {apiKeys.map((key) => {
            const envCfg = ENV_CONFIG[key.environment] || ENV_CONFIG.sandbox;
            return (
            <Card key={key.id} className={`border-l-4 ${envCfg.borderColor}`}>
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <span className="font-medium text-foreground truncate">{key.brandName}</span>
                    <Badge className={`${envCfg.bgColor} ${envCfg.color} border ${envCfg.borderColor} text-xs font-semibold`}>
                      <span className={`inline-block h-1.5 w-1.5 rounded-full mr-1.5 ${envCfg.dotColor}`} />
                      {envCfg.label}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button variant="ghost" size="icon" onClick={() => startEdit(key)}>
                      <Edit className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" className="text-red-500 hover:text-red-700"
                      onClick={() => { if (confirm("Delete these credentials?")) deleteMutation.mutate(key.id); }}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  {key.clientId && (
                    <div className="min-w-0">
                      <span className="text-xs text-muted-foreground">Client ID</span>
                      <div className="flex items-center gap-1">
                        <code className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded truncate block">{key.clientId}</code>
                        <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={() => copyToClipboard(key.clientId, `${key.id}-cid`)}>
                          {copiedField === `${key.id}-cid` ? <Check className="h-3 w-3 text-green-500" /> : <Copy className="h-3 w-3" />}
                        </Button>
                      </div>
                    </div>
                  )}
                  {key.clientSecret && (
                    <div className="min-w-0">
                      <span className="text-xs text-muted-foreground">Client Secret</span>
                      <code className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded block mt-0.5 truncate">{key.clientSecret}</code>
                    </div>
                  )}
                  {key.apiKey && (
                    <div className="min-w-0">
                      <span className="text-xs text-muted-foreground">API Key</span>
                      <code className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded block mt-0.5 truncate">{key.apiKey}</code>
                    </div>
                  )}
                  {key.authToken && (
                    <div className="min-w-0">
                      <span className="text-xs text-muted-foreground">Auth Token</span>
                      <code className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded block mt-0.5 truncate">{key.authToken}</code>
                    </div>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-2">Last updated: {new Date(key.updatedAt).toLocaleString()}</p>
              </CardContent>
            </Card>
          );
          })}
        </div>
      )}
    </div>
  );
}

const DEFAULT_TEST_CASES: Omit<TestCase, "id">[] = [
  { category: "Authentication", name: "OAuth token request", endpoint: "POST /oauth/token", method: "POST", expectedResult: "Returns access_token with 3600s expiry", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Authentication", name: "Token refresh", endpoint: "POST /oauth/token", method: "POST", expectedResult: "New token issued before expiry", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Authentication", name: "Invalid credentials", endpoint: "POST /oauth/token", method: "POST", expectedResult: "401 Unauthorized error response", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Subscriber/Line Management", name: "Create subscriber", endpoint: "POST /v1/subscribers", method: "POST", expectedResult: "Returns subscriber_id and status 'created'", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Subscriber/Line Management", name: "Fetch subscriber status", endpoint: "GET /v1/subscribers/{subscriber_id}", method: "GET", expectedResult: "Returns subscriber record with lifecycle status", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Subscriber/Line Management", name: "Suspend line", endpoint: "POST /v1/subscribers/{subscriber_id}/suspend", method: "POST", expectedResult: "Status changes to 'suspended'", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Subscriber/Line Management", name: "Resume line", endpoint: "POST /v1/subscribers/{subscriber_id}/resume", method: "POST", expectedResult: "Status changes back to 'active'", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Subscriber/Line Management", name: "Cancel/terminate line", endpoint: "DELETE /v1/subscribers/{subscriber_id}", method: "DELETE", expectedResult: "Status changes to 'terminated'", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Management", name: "Request new number", endpoint: "POST /v1/numbers", method: "POST", expectedResult: "Returns assigned number with area_code match", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Management", name: "MSISDN inventory lookup", endpoint: "GET /v1/numbers/available", method: "GET", expectedResult: "Returns list of available numbers", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Management", name: "Reserve a number", endpoint: "POST /v1/numbers/reserve", method: "POST", expectedResult: "Number held for onboarding window", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "eSIM Provisioning", name: "Provision eSIM", endpoint: "POST /v1/esim/provision", method: "POST", expectedResult: "eSIM profile generated for subscriber", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "eSIM Provisioning", name: "Retrieve eSIM activation data/QR code", endpoint: "GET /v1/esim/{subscriber_id}", method: "GET", expectedResult: "Returns qr_code, activation_code, smdp_address", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Porting", name: "Submit port request", endpoint: "POST /v1/porting", method: "POST", expectedResult: "Returns port_id with status 'porting_in'", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Porting", name: "Check port status", endpoint: "GET /v1/porting/{port_id}", method: "GET", expectedResult: "Returns current port status", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Porting", name: "Validate ACCOUNT_MISMATCH failure", endpoint: "POST /v1/porting", method: "POST", expectedResult: "Returns ACCOUNT_MISMATCH error code", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Porting", name: "Validate ZIP_MISMATCH failure", endpoint: "POST /v1/porting", method: "POST", expectedResult: "Returns ZIP_MISMATCH error code", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Porting", name: "Validate NAME_MISMATCH failure", endpoint: "POST /v1/porting", method: "POST", expectedResult: "Returns NAME_MISMATCH error code", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Porting", name: "Validate NUMBER_NOT_PORTABLE failure", endpoint: "POST /v1/porting", method: "POST", expectedResult: "Returns NUMBER_NOT_PORTABLE error code", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Number Porting", name: "Validate CARRIER_REJECTED failure", endpoint: "POST /v1/porting", method: "POST", expectedResult: "Returns CARRIER_REJECTED error code", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Usage & Billing", name: "Get current usage", endpoint: "GET /v1/usage/{subscriber_id}", method: "GET", expectedResult: "Returns data, voice, SMS usage for current cycle", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Usage & Billing", name: "Get remaining balance", endpoint: "GET /v1/usage/{subscriber_id}/remaining", method: "GET", expectedResult: "Returns remaining data, voice, SMS balance", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Usage & Billing", name: "Get billing cycle info", endpoint: "GET /v1/subscribers/{subscriber_id}/billing", method: "GET", expectedResult: "Returns cycle_start, cycle_end, data_reset_date", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Webhooks", name: "Verify webhook signature", endpoint: "N/A (X-Dot-Signature header)", method: "N/A", expectedResult: "HMAC SHA-256 signature validates correctly", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Webhooks", name: "Test subscriber.created event", endpoint: "Webhook endpoint", method: "POST", expectedResult: "Event received and processed", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Webhooks", name: "Test subscriber.activated event", endpoint: "Webhook endpoint", method: "POST", expectedResult: "Event received and processed", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Webhooks", name: "Test subscriber.suspended event", endpoint: "Webhook endpoint", method: "POST", expectedResult: "Event received and processed", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Webhooks", name: "Test usage.updated event", endpoint: "Webhook endpoint", method: "POST", expectedResult: "Event received and processed", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Webhooks", name: "Test porting.started event", endpoint: "Webhook endpoint", method: "POST", expectedResult: "Event received and processed", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Webhooks", name: "Test porting.completed event", endpoint: "Webhook endpoint", method: "POST", expectedResult: "Event received and processed", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Webhooks", name: "Test porting.failed event", endpoint: "Webhook endpoint", method: "POST", expectedResult: "Event received and processed", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Error Handling", name: "Invalid request returns proper error JSON", endpoint: "POST /v1/subscribers", method: "POST", expectedResult: "Returns {error: {code, message, details}}", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Error Handling", name: "Idempotency key deduplication", endpoint: "POST /v1/subscribers", method: "POST", expectedResult: "Duplicate request returns original response", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Quickstart Flow (v2/v3)", name: "Create end user", endpoint: "POST /v2/end-users", method: "POST", expectedResult: "Returns endUserId with ACTIVE status", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Quickstart Flow (v2/v3)", name: "Activate line", endpoint: "POST /v3/lines/line", method: "POST", expectedResult: "Returns lineId, phoneNumber, activationUrl", status: "not_tested", lastTestedAt: null, testerNotes: "" },
  { category: "Quickstart Flow (v2/v3)", name: "Retrieve line details", endpoint: "GET /v3/end-users/{endUserId}/lines", method: "GET", expectedResult: "Returns lines array with usage data", status: "not_tested", lastTestedAt: null, testerNotes: "" },
];

function TestChecklistSection({ brands }: { brands: Brand[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedBrand, setSelectedBrand] = useState<string>("");
  const [editingCase, setEditingCase] = useState<{ checklistId: string; testCase: TestCase } | null>(null);
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [filterStatus, setFilterStatus] = useState<string>("all");

  const { data: checklists = [], isLoading } = useQuery<TestChecklist[]>({
    queryKey: ["/api/admin/developer/test-checklists"],
  });

  const createMutation = useMutation({
    mutationFn: (brandId: string) => apiRequest("POST", "/api/admin/developer/test-checklists", { brandId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/test-checklists"] });
      toast({ title: "Created", description: "Test checklist created for brand." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to create checklist", variant: "destructive" });
    },
  });

  const updateCaseMutation = useMutation({
    mutationFn: ({ checklistId, caseId, data }: { checklistId: string; caseId: string; data: Partial<TestCase> }) =>
      apiRequest("PUT", `/api/admin/developer/test-checklists/${checklistId}/cases/${caseId}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/test-checklists"] });
      setEditingCase(null);
      toast({ title: "Updated", description: "Test case updated." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to update test case", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/developer/test-checklists/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/test-checklists"] });
      toast({ title: "Deleted", description: "Test checklist removed." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to delete checklist", variant: "destructive" });
    },
  });

  const categories = Array.from(new Set(DEFAULT_TEST_CASES.map(tc => tc.category)));

  const getStatusIcon = (status: string) => {
    switch (status) {
      case "pass": return <CheckCircle2 className="h-4 w-4 text-green-500" />;
      case "fail": return <XCircle className="h-4 w-4 text-red-500" />;
      default: return <Clock className="h-4 w-4 text-muted-foreground" />;
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "pass": return <Badge className="bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400">Pass</Badge>;
      case "fail": return <Badge className="bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400">Fail</Badge>;
      default: return <Badge variant="outline">Not Tested</Badge>;
    }
  };

  const getProgress = (checklist: TestChecklist) => {
    const total = checklist.testCases.length;
    const passed = checklist.testCases.filter(tc => tc.status === "pass").length;
    const failed = checklist.testCases.filter(tc => tc.status === "fail").length;
    const tested = passed + failed;
    return { total, passed, failed, tested, percent: total > 0 ? Math.round((tested / total) * 100) : 0 };
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <ClipboardList className="h-5 w-5 text-indigo-500" />
            API Test Checklist
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            Track test case execution for each brand launch. Each checklist contains {DEFAULT_TEST_CASES.length} test cases.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={selectedBrand} onValueChange={setSelectedBrand}>
            <SelectTrigger className="w-[200px]">
              <SelectValue placeholder="Select brand" />
            </SelectTrigger>
            <SelectContent>
              {brands.map(b => (
                <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" onClick={() => selectedBrand && createMutation.mutate(selectedBrand)} disabled={!selectedBrand || createMutation.isPending}>
            {createMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            <Plus className="h-4 w-4 mr-1" />
            New Checklist
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
        </div>
      ) : checklists.length === 0 ? (
        <Card>
          <CardContent className="text-center py-8">
            <ClipboardList className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
            <p className="font-medium text-foreground">No test checklists created</p>
            <p className="text-sm text-muted-foreground mt-1">Select a brand and create a new checklist to start tracking API tests.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {checklists.map((checklist) => {
            const progress = getProgress(checklist);
            const filteredCases = checklist.testCases.filter(tc => {
              if (filterCategory !== "all" && tc.category !== filterCategory) return false;
              if (filterStatus !== "all" && tc.status !== filterStatus) return false;
              return true;
            });

            const groupedCases: Record<string, TestCase[]> = {};
            filteredCases.forEach(tc => {
              if (!groupedCases[tc.category]) groupedCases[tc.category] = [];
              groupedCases[tc.category].push(tc);
            });

            return (
              <Card key={checklist.id}>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <div>
                      <CardTitle className="text-base flex items-center gap-2">
                        {checklist.brandName}
                        <Badge variant="outline" className="font-normal">{progress.tested}/{progress.total} tested</Badge>
                      </CardTitle>
                      <CardDescription>Created {new Date(checklist.createdAt).toLocaleDateString()}</CardDescription>
                    </div>
                    <Button variant="ghost" size="icon" className="text-red-500 hover:text-red-700"
                      onClick={() => { if (confirm("Delete this test checklist?")) deleteMutation.mutate(checklist.id); }}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="mt-3">
                    <div className="flex items-center gap-4 text-sm mb-2">
                      <span className="text-green-600 font-medium">{progress.passed} passed</span>
                      <span className="text-red-600 font-medium">{progress.failed} failed</span>
                      <span className="text-muted-foreground">{progress.total - progress.tested} remaining</span>
                    </div>
                    <div className="w-full bg-muted rounded-full h-2">
                      <div className="bg-green-500 h-2 rounded-full transition-all" style={{ width: `${progress.total > 0 ? (progress.passed / progress.total) * 100 : 0}%` }} />
                    </div>
                  </div>
                  <div className="flex gap-2 mt-3">
                    <Select value={filterCategory} onValueChange={setFilterCategory}>
                      <SelectTrigger className="w-[200px]">
                        <SelectValue placeholder="Filter by category" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Categories</SelectItem>
                        {categories.map(c => (
                          <SelectItem key={c} value={c}>{c}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={filterStatus} onValueChange={setFilterStatus}>
                      <SelectTrigger className="w-[150px]">
                        <SelectValue placeholder="Filter by status" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Statuses</SelectItem>
                        <SelectItem value="not_tested">Not Tested</SelectItem>
                        <SelectItem value="pass">Pass</SelectItem>
                        <SelectItem value="fail">Fail</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-6">
                    {Object.entries(groupedCases).map(([category, cases]) => (
                      <div key={category}>
                        <h4 className="font-semibold text-foreground mb-3 flex items-center gap-2">
                          <Shield className="h-4 w-4 text-muted-foreground" />
                          {category}
                          <Badge variant="outline" className="text-xs font-normal">
                            {cases.filter(c => c.status === "pass").length}/{cases.length}
                          </Badge>
                        </h4>
                        <div className="space-y-2">
                          {cases.map((tc) => (
                            <div key={tc.id} className={`flex items-center gap-3 p-3 rounded-lg border transition-colors ${
                              tc.status === "pass" ? "bg-green-50 dark:bg-green-950/20 border-green-200 dark:border-green-900" :
                              tc.status === "fail" ? "bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-900" :
                              "bg-background border-border"
                            }`}>
                              {getStatusIcon(tc.status)}
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-medium text-foreground">{tc.name}</span>
                                  <code className="text-xs bg-muted px-1.5 py-0.5 rounded font-mono">{tc.endpoint}</code>
                                </div>
                                <div className="flex items-center gap-3 mt-1">
                                  <span className="text-xs text-muted-foreground">Expected: {tc.expectedResult}</span>
                                </div>
                                {tc.lastTestedAt && (
                                  <span className="text-xs text-muted-foreground">Tested: {new Date(tc.lastTestedAt).toLocaleString()}</span>
                                )}
                                {tc.testerNotes && (
                                  <p className="text-xs text-muted-foreground mt-1 italic">Note: {tc.testerNotes}</p>
                                )}
                              </div>
                              <div className="flex items-center gap-1">
                                {getStatusBadge(tc.status)}
                                <Button variant="ghost" size="sm" onClick={() => setEditingCase({ checklistId: checklist.id, testCase: tc })}>
                                  <Edit className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={editingCase !== null} onOpenChange={(open) => { if (!open) setEditingCase(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Update Test Case</DialogTitle>
            <DialogDescription>{editingCase?.testCase.name}</DialogDescription>
          </DialogHeader>
          {editingCase && (
            <div className="space-y-4">
              <div>
                <Label>Status</Label>
                <Select
                  value={editingCase.testCase.status}
                  onValueChange={(v: "not_tested" | "pass" | "fail") =>
                    setEditingCase(prev => prev ? { ...prev, testCase: { ...prev.testCase, status: v } } : null)
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="not_tested">Not Tested</SelectItem>
                    <SelectItem value="pass">Pass</SelectItem>
                    <SelectItem value="fail">Fail</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Tester Notes</Label>
                <Textarea
                  value={editingCase.testCase.testerNotes}
                  onChange={(e) =>
                    setEditingCase(prev => prev ? { ...prev, testCase: { ...prev.testCase, testerNotes: e.target.value } } : null)
                  }
                  placeholder="Add notes about the test result..."
                  rows={3}
                />
              </div>
              <div className="text-sm text-muted-foreground">
                <p><strong>Endpoint:</strong> {editingCase.testCase.endpoint}</p>
                <p><strong>Expected:</strong> {editingCase.testCase.expectedResult}</p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingCase(null)}>Cancel</Button>
            <Button
              onClick={() => {
                if (editingCase) {
                  updateCaseMutation.mutate({
                    checklistId: editingCase.checklistId,
                    caseId: editingCase.testCase.id,
                    data: {
                      status: editingCase.testCase.status,
                      testerNotes: editingCase.testCase.testerNotes,
                      lastTestedAt: editingCase.testCase.status !== "not_tested" ? new Date().toISOString() : null,
                    },
                  });
                }
              }}
              disabled={updateCaseMutation.isPending}
            >
              {updateCaseMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface LaunchCheckItem {
  id: string;
  name: string;
  description: string;
  status: "not_started" | "in_progress" | "completed" | "blocked";
  assignedTo?: string;
  notes?: string;
}

interface LaunchCheckCategory {
  id: string;
  name: string;
  icon: typeof Shield;
  color: string;
  items: LaunchCheckItem[];
}

const LAUNCH_CHECK_CATEGORIES: LaunchCheckCategory[] = [
  {
    id: "wholesale-billing",
    name: "Wholesale Billing",
    icon: Landmark,
    color: "text-emerald-600",
    items: [
      { id: "wb-1", name: "Wholesale contract activation", description: "Confirm wholesale contract is signed and active for all target suppliers", status: "not_started" },
      { id: "wb-2", name: "Rate plan cost alignment", description: "Verify rate plan costs match wholesale contract terms (host network, data, platform, software)", status: "not_started" },
      { id: "wb-3", name: "Invoice reconciliation process", description: "Set up automated invoice reconciliation between Dot billing and supplier invoices", status: "not_started" },
      { id: "wb-4", name: "Billing cycle configuration", description: "Configure billing cycles, proration rules, and payment terms per brand", status: "not_started" },
      { id: "wb-5", name: "Tax configuration", description: "Validate tax rates, exemptions, and regulatory surcharges are properly configured", status: "not_started" },
      { id: "wb-6", name: "Revenue share setup", description: "Confirm revenue share percentages and payout schedules are configured", status: "not_started" },
    ],
  },
  {
    id: "regulatory-compliance",
    name: "Regulatory Compliance",
    icon: Shield,
    color: "text-blue-600",
    items: [
      { id: "rc-1", name: "CRTC / FCC registration", description: "Verify telecom regulatory registration is current and valid for operating regions", status: "not_started" },
      { id: "rc-2", name: "E911 compliance", description: "Confirm E911 service is provisioned and tested for all subscriber lines", status: "not_started" },
      { id: "rc-3", name: "CPNI policy enforcement", description: "Validate Customer Proprietary Network Information access controls and audit logs", status: "not_started" },
      { id: "rc-4", name: "CASL / CAN-SPAM compliance", description: "Verify opt-in consent management and unsubscribe mechanisms for marketing comms", status: "not_started" },
      { id: "rc-5", name: "Number portability obligations", description: "Confirm inbound/outbound porting processes meet regulatory timelines", status: "not_started" },
      { id: "rc-6", name: "Lawful intercept readiness", description: "Verify lawful intercept infrastructure and LEA coordination procedures are in place", status: "not_started" },
      { id: "rc-7", name: "Accessibility requirements", description: "Ensure TTY/RTT support and accessibility standards compliance", status: "not_started" },
      { id: "rc-8", name: "Data privacy (PIPEDA / CCPA)", description: "Confirm data handling, retention, and deletion policies meet privacy regulations", status: "not_started" },
    ],
  },
  {
    id: "connectivity",
    name: "Connectivity Checks",
    icon: Wifi,
    color: "text-purple-600",
    items: [
      { id: "cn-1", name: "Core network connectivity", description: "Verify connectivity to MTEL core network elements (MME, PGW, SGW)", status: "not_started" },
      { id: "cn-2", name: "Data session establishment", description: "Test end-to-end data session from device through APN to internet", status: "not_started" },
      { id: "cn-3", name: "Voice call routing", description: "Validate voice call origination and termination across all supported networks", status: "not_started" },
      { id: "cn-4", name: "SMS/MMS delivery", description: "Test SMS and MMS send/receive across carrier interconnects", status: "not_started" },
      { id: "cn-5", name: "Roaming partner validation", description: "Confirm roaming agreements are active and data/voice works on partner networks", status: "not_started" },
      { id: "cn-6", name: "eSIM provisioning flow", description: "Validate eSIM download, installation, and activation on supported devices", status: "not_started" },
      { id: "cn-7", name: "Network failover", description: "Test failover behavior between network types (5G → 4G → 3G)", status: "not_started" },
      { id: "cn-8", name: "VoLTE / VoWiFi readiness", description: "Confirm VoLTE and Wi-Fi Calling are enabled and functioning on target devices", status: "not_started" },
    ],
  },
  {
    id: "support-integration",
    name: "Support Integration",
    icon: Headphones,
    color: "text-orange-600",
    items: [
      { id: "si-1", name: "Ticketing system integration", description: "Confirm support ticket system is connected and routing tickets properly", status: "not_started" },
      { id: "si-2", name: "CSM assignment", description: "Verify dedicated Customer Success Manager is assigned for the brand", status: "not_started" },
      { id: "si-3", name: "Slack channel provisioning", description: "Set up dedicated shared Slack channel between partner and Dot team", status: "not_started" },
      { id: "si-4", name: "SLA-based email support", description: "Configure SLA-based email support with response time commitments", status: "not_started" },
      { id: "si-5", name: "Escalation procedures", description: "Document and test escalation paths for P1/P2/P3 incidents", status: "not_started" },
      { id: "si-6", name: "Knowledge base articles", description: "Ensure help articles and FAQ content are published for the brand", status: "not_started" },
      { id: "si-7", name: "TaaS AI assistant configuration", description: "Verify AI help assistant is trained with brand-specific knowledge documents", status: "not_started" },
    ],
  },
  {
    id: "role-management",
    name: "Role Management Setup",
    icon: Users,
    color: "text-indigo-600",
    items: [
      { id: "rm-1", name: "Owner account provisioning", description: "Confirm brand owner account is created with full owner-level permissions", status: "not_started" },
      { id: "rm-2", name: "Admin role assignments", description: "Assign admin roles to designated brand team members", status: "not_started" },
      { id: "rm-3", name: "User role configuration", description: "Configure default user roles and permission boundaries for brand subscribers", status: "not_started" },
      { id: "rm-4", name: "SSO/OIDC integration", description: "Set up Single Sign-On (SAML 2.0 or OIDC) if required by the brand", status: "not_started" },
      { id: "rm-5", name: "SCIM provisioning", description: "Configure SCIM 2.0 user provisioning if enterprise directory sync is needed", status: "not_started" },
      { id: "rm-6", name: "Invite system configuration", description: "Verify owner can send invites and assign roles to new team members", status: "not_started" },
      { id: "rm-7", name: "Permission matrix review", description: "Review and confirm permission matrix aligns with brand's operational model", status: "not_started" },
    ],
  },
  {
    id: "brand-setup",
    name: "Brand Setup",
    icon: Tag,
    color: "text-pink-600",
    items: [
      { id: "bs-1", name: "Brand profile creation", description: "Create brand record with name, logo, color scheme, and organization linkage", status: "not_started" },
      { id: "bs-2", name: "Network name configuration", description: "Configure the network display name that appears on subscriber devices", status: "not_started" },
      { id: "bs-3", name: "Welcome SMS template", description: "Set up the welcome SMS message sent to new subscribers upon activation", status: "not_started" },
      { id: "bs-4", name: "APN configuration", description: "Configure Access Point Name settings for the brand's data connectivity", status: "not_started" },
      { id: "bs-5", name: "Voicemail greeting and setup", description: "Configure default voicemail greetings, PIN rules, and notification preferences", status: "not_started" },
      { id: "bs-6", name: "Shortcode configuration", description: "Set up North American shortcodes (611 support, 411 directory, 911 emergency)", status: "not_started" },
      { id: "bs-7", name: "Branding assets upload", description: "Upload brand logo, favicon, app icons, and marketing assets to the platform", status: "not_started" },
      { id: "bs-8", name: "Customer-facing domain setup", description: "Configure custom domain for the brand's subscriber portal and landing pages", status: "not_started" },
      { id: "bs-9", name: "Notification templates", description: "Configure email and SMS templates for account notifications (usage alerts, billing, etc.)", status: "not_started" },
      { id: "bs-10", name: "Terms of service and privacy policy", description: "Upload and link brand-specific terms of service and privacy policy documents", status: "not_started" },
      { id: "bs-11", name: "Rate plan assignment", description: "Assign and publish rate plans available for the brand's subscribers", status: "not_started" },
      { id: "bs-12", name: "OTA SIM profile configuration", description: "Configure Over-The-Air SIM profile push settings for the brand", status: "not_started" },
    ],
  },
  {
    id: "inventory",
    name: "Inventory",
    icon: Package,
    color: "text-teal-600",
    items: [
      { id: "inv-1", name: "SIM profile inventory allocation", description: "Confirm sufficient SIM profiles (eSIM/pSIM) are allocated and available for the brand launch", status: "not_started" },
      { id: "inv-2", name: "SIM profile type configuration", description: "Verify correct SIM profile types are configured (consumer eSIM, IoT, M2M) per brand requirements", status: "not_started" },
      { id: "inv-3", name: "SIM profile provisioning pipeline", description: "Test end-to-end SIM profile provisioning from inventory to subscriber activation", status: "not_started" },
      { id: "inv-4", name: "SIM profile replenishment threshold", description: "Set low-inventory alert thresholds and automatic replenishment triggers", status: "not_started" },
      { id: "inv-5", name: "Phone number inventory allocation", description: "Confirm phone number blocks are reserved and allocated for the brand's target markets", status: "not_started" },
      { id: "inv-6", name: "Number range coverage verification", description: "Verify number inventory covers all required area codes and regions for launch", status: "not_started" },
      { id: "inv-7", name: "Number reservation and hold rules", description: "Configure number reservation windows and expiry rules for onboarding flows", status: "not_started" },
      { id: "inv-8", name: "Number inventory replenishment", description: "Set low-inventory thresholds for phone numbers and establish replenishment process with carriers", status: "not_started" },
      { id: "inv-9", name: "Vanity / golden number management", description: "Identify and reserve any premium or vanity numbers requested by the brand", status: "not_started" },
    ],
  },
];

function LaunchChecksSection() {
  const [checkStates, setCheckStates] = useState<Record<string, LaunchCheckItem["status"]>>({});
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(new Set(LAUNCH_CHECK_CATEGORIES.map(c => c.id)));
  const [notes, setNotes] = useState<Record<string, string>>({});

  const toggleCategory = (catId: string) => {
    setExpandedCategories(prev => {
      const next = new Set(prev);
      if (next.has(catId)) next.delete(catId); else next.add(catId);
      return next;
    });
  };

  const updateStatus = (itemId: string, status: LaunchCheckItem["status"]) => {
    setCheckStates(prev => ({ ...prev, [itemId]: status }));
  };

  const getStatus = (itemId: string, defaultStatus: LaunchCheckItem["status"]) => {
    return checkStates[itemId] ?? defaultStatus;
  };

  const statusIcon = (status: LaunchCheckItem["status"]) => {
    switch (status) {
      case "completed": return <CheckCircle2 className="h-4 w-4 text-green-500" />;
      case "in_progress": return <Clock className="h-4 w-4 text-amber-500" />;
      case "blocked": return <AlertTriangle className="h-4 w-4 text-red-500" />;
      default: return <div className="h-4 w-4 rounded-full border-2 border-muted-foreground/30" />;
    }
  };

  const statusLabel = (status: LaunchCheckItem["status"]) => {
    switch (status) {
      case "completed": return "Completed";
      case "in_progress": return "In Progress";
      case "blocked": return "Blocked";
      default: return "Not Started";
    }
  };

  const totalItems = LAUNCH_CHECK_CATEGORIES.reduce((sum, c) => sum + c.items.length, 0);
  const completedItems = LAUNCH_CHECK_CATEGORIES.reduce((sum, c) =>
    sum + c.items.filter(i => getStatus(i.id, i.status) === "completed").length, 0);
  const progressPercent = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Rocket className="h-5 w-5 text-indigo-600" />
            Launch Readiness Checks
          </CardTitle>
          <CardDescription>
            Operational readiness verification for brand launches. Complete all categories before go-live.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-4 mb-2">
            <div className="flex-1 h-3 bg-muted rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-indigo-500 to-emerald-500 rounded-full transition-all duration-500"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <span className="text-sm font-medium text-foreground min-w-[60px] text-right">
              {completedItems}/{totalItems} ({progressPercent}%)
            </span>
          </div>
          <div className="flex gap-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-green-500" /> Completed</span>
            <span className="flex items-center gap-1"><Clock className="h-3 w-3 text-amber-500" /> In Progress</span>
            <span className="flex items-center gap-1"><AlertTriangle className="h-3 w-3 text-red-500" /> Blocked</span>
            <span className="flex items-center gap-1"><div className="h-3 w-3 rounded-full border-2 border-muted-foreground/30" /> Not Started</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Quick Links</CardTitle>
          <CardDescription>
            Centralized admin pages for the most common pre-launch tasks.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 md:grid-cols-2">
            <Link href="/admin/wholesale-contracts">
              <a className="block group">
                <div className="border rounded-lg p-4 hover:border-indigo-500 hover:shadow-sm transition-all cursor-pointer h-full">
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-lg bg-indigo-100 dark:bg-indigo-950/40 flex items-center justify-center shrink-0">
                      <FileText className="h-5 w-5 text-indigo-600" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-semibold text-foreground group-hover:text-indigo-600 transition-colors">
                        Wholesale Contracts
                      </h3>
                      <p className="text-xs text-muted-foreground mt-1">
                        Manage Dot ↔ brand agreements: rate cards, signatures, and signed PDFs.
                      </p>
                    </div>
                  </div>
                </div>
              </a>
            </Link>
            <Link href="/admin/payment-methods">
              <a className="block group">
                <div className="border rounded-lg p-4 hover:border-emerald-500 hover:shadow-sm transition-all cursor-pointer h-full">
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-lg bg-emerald-100 dark:bg-emerald-950/40 flex items-center justify-center shrink-0">
                      <CreditCard className="h-5 w-5 text-emerald-600" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-semibold text-foreground group-hover:text-emerald-600 transition-colors">
                        Brand Payment Methods
                      </h3>
                      <p className="text-xs text-muted-foreground mt-1">
                        How brands pay Dot: Stripe auto-charge or offline invoicing per brand.
                      </p>
                    </div>
                  </div>
                </div>
              </a>
            </Link>
          </div>
        </CardContent>
      </Card>

      {LAUNCH_CHECK_CATEGORIES.map(category => {
        const Icon = category.icon;
        const catCompleted = category.items.filter(i => getStatus(i.id, i.status) === "completed").length;
        const isExpanded = expandedCategories.has(category.id);

        return (
          <Card key={category.id}>
            <CardHeader
              className="cursor-pointer hover:bg-muted/30 transition-colors rounded-t-lg"
              onClick={() => toggleCategory(category.id)}
            >
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Icon className={`h-5 w-5 ${category.color}`} />
                  {category.name}
                  <Badge variant="outline" className="ml-2 text-xs">
                    {catCompleted}/{category.items.length}
                  </Badge>
                </CardTitle>
                {isExpanded ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
              </div>
            </CardHeader>
            {isExpanded && (
              <CardContent className="pt-0">
                <div className="space-y-2">
                  {category.items.map(item => {
                    const currentStatus = getStatus(item.id, item.status);
                    return (
                      <div key={item.id} className="flex items-start gap-3 p-3 rounded-lg border bg-card hover:bg-muted/20 transition-colors">
                        <div className="mt-0.5">{statusIcon(currentStatus)}</div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-sm text-foreground">{item.name}</span>
                          </div>
                          <p className="text-xs text-muted-foreground mt-0.5">{item.description}</p>
                          {notes[item.id] && (
                            <p className="text-xs text-blue-600 dark:text-blue-400 mt-1 italic">Note: {notes[item.id]}</p>
                          )}
                        </div>
                        <Select value={currentStatus} onValueChange={(v) => updateStatus(item.id, v as LaunchCheckItem["status"])}>
                          <SelectTrigger className="w-[130px] h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="not_started">Not Started</SelectItem>
                            <SelectItem value="in_progress">In Progress</SelectItem>
                            <SelectItem value="completed">Completed</SelectItem>
                            <SelectItem value="blocked">Blocked</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            )}
          </Card>
        );
      })}
    </div>
  );
}

interface OxioStatusResponse {
  configured: boolean;
  baseUrl: string | null;
  environment: string;
  usingProductionSecrets?: boolean;
  warning?: string | null;
  brandId?: string | null;
  brandIdSource?: string;
  hasApiKey: boolean;
  hasAuthToken: boolean;
  counts: { total: number; linked: number; pending: number; failed: number };
  backfill: {
    running: boolean;
    total: number;
    processed: number;
    linked: number;
    failed: number;
    startedAt: string | null;
    finishedAt: string | null;
    lastError: string | null;
  };
  identityRepairReadiness: {
    total: number;
    current: number;
    needsRepair: number;
    failed: number;
  };
  identityRepair: OxioIdentityRepairSummary | null;
}

interface OxioIdentityRepairSummary {
  runId: string;
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  processed: number;
  verified: number;
  changed: number;
  alreadyCurrent: number;
  reconciled: number;
  failed: number;
  unresolved: number;
  createdLines: 0;
  currentBaseUrl: string;
  environment: string;
  lastError: string | null;
}

interface OxioTestResponse { ok: boolean; message: string }
interface OxioBackfillResponse { started?: boolean; reason?: string; message?: string }
interface OxioIdentityRepairResponse {
  started: boolean;
  reason?: string;
  state?: OxioIdentityRepairSummary;
}

function OxioIntegrationPanel() {
  const { toast } = useToast();
  const statusQuery = useQuery<OxioStatusResponse>({
    queryKey: ["/api/admin/developer/oxio/status"],
    refetchInterval: 5000,
  });

  const testMutation = useMutation<OxioTestResponse, Error>({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/developer/oxio/test-connection");
      return (await res.json()) as OxioTestResponse;
    },
    onSuccess: (data) => {
      toast({
        title: data.ok ? "Dot connection OK" : "Dot connection failed",
        description: data.message,
        variant: data.ok ? "default" : "destructive",
      });
    },
    onError: (e: Error) => toast({ title: "Test failed", description: e.message, variant: "destructive" }),
  });

  const backfillMutation = useMutation<OxioBackfillResponse, Error>({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/developer/oxio/backfill");
      return (await res.json()) as OxioBackfillResponse;
    },
    onSuccess: (data) => {
      toast({
        title: "Backfill",
        description: data.message || data.reason || (data.started ? "Backfill started" : "Backfill processing"),
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/oxio/status"] });
    },
    onError: (e: Error) => toast({ title: "Backfill failed", description: e.message, variant: "destructive" }),
  });

  const identityRepairMutation = useMutation<OxioIdentityRepairResponse, Error>({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/developer/oxio/identity-repair");
      return res.json();
    },
    onSuccess: (data) => {
      toast({
        title: "Identity Repair started",
        description: data.reason || "Dot identities are being verified and rebound where required. No lines will be created.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/developer/oxio/status"] });
    },
    onError: (e: Error) =>
      toast({ title: "Identity Repair could not start", description: e.message, variant: "destructive" }),
  });

  const status = statusQuery.data;
  const counts = status?.counts ?? { total: 0, linked: 0, pending: 0, failed: 0 };
  const backfill = status?.backfill ?? {
    running: false,
    processed: 0,
    total: 0,
    linked: 0,
    failed: 0,
    startedAt: null,
    finishedAt: null,
    lastError: null,
  };
  const repairReadiness = status?.identityRepairReadiness ?? { total: 0, current: 0, needsRepair: 0, failed: 0 };
  const identityRepair = status?.identityRepair;

  return (
    <div className="space-y-6" data-testid="oxio-integration-panel">
      <Card>
        <CardHeader>
          <CardTitle>Dot Connection</CardTitle>
          <CardDescription>End-user provisioning to Dot via /v2/end-users</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-sm">
            <div>
              <div className="text-muted-foreground">Environment</div>
              <div className="font-medium" data-testid="oxio-status-environment">
                {status?.environment ? (
                  <Badge className={status.environment === "production" ? "bg-red-100 text-red-800" : "bg-blue-100 text-blue-800"}>
                    {status.environment}
                  </Badge>
                ) : (
                  "—"
                )}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground">Base URL</div>
              <div className="font-mono text-xs break-all">{status?.baseUrl || "—"}</div>
              <div className="text-muted-foreground mt-1">Brand ID</div>
              <div className="font-mono text-xs break-all" data-testid="oxio-status-brand-id">{status?.brandId || "not configured"}</div>
            </div>
            <div>
              <div className="text-muted-foreground">Credentials</div>
              <div>
                {status?.hasApiKey && status?.hasAuthToken ? (
                  <Badge className="bg-green-100 text-green-800">Configured</Badge>
                ) : (
                  <Badge variant="destructive">Missing</Badge>
                )}
              </div>
            </div>
            <div className="flex items-end gap-2">
              <Button
                size="sm"
                onClick={() => testMutation.mutate()}
                disabled={testMutation.isPending}
                data-testid="oxio-test-connection"
              >
                {testMutation.isPending ? "Testing…" : "Test Connection"}
              </Button>
            </div>
          </div>

          {status?.warning && (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-900 dark:text-amber-200" data-testid="oxio-status-warning">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-amber-600" />
              <span>{status.warning}</span>
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard label="Total Users" value={counts.total} />
            <StatCard label="Linked" value={counts.linked} tone="green" />
            <StatCard label="Pending" value={counts.pending} tone="amber" />
            <StatCard label="Failed" value={counts.failed} tone="red" />
          </div>
        </CardContent>
      </Card>

      <Card data-testid="oxio-identity-repair">
        <CardHeader className="flex flex-row items-start justify-between gap-3">
          <div>
            <CardTitle>Identity Repair</CardTitle>
            <CardDescription>
              Verifies every eligible user under the active Dot credentials, rebinds stale identities, and reconciles
              existing lines. This operation never creates or allocates a line.
            </CardDescription>
          </div>
          <Button
            onClick={() => identityRepairMutation.mutate()}
            disabled={
              identityRepairMutation.isPending ||
              !!identityRepair?.running ||
              backfill.running ||
              !status?.configured
            }
            data-testid="oxio-start-identity-repair"
          >
            {identityRepair?.running
              ? "Repair running…"
              : identityRepair && identityRepair.unresolved > 0
                ? "Resume Identity Repair"
                : "Start Identity Repair"}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard label="Current" value={repairReadiness.current} tone="green" />
            <StatCard label="Needs Repair" value={repairReadiness.needsRepair} tone="amber" />
            <StatCard label="Readiness Failed" value={repairReadiness.failed} tone="red" />
            <StatCard label="Eligible Users" value={repairReadiness.total} />
          </div>
          {identityRepair ? (
            <div className="rounded-md border bg-muted/30 p-3 space-y-2 text-sm">
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <span>Progress: <strong>{identityRepair.processed}/{identityRepair.total}</strong></span>
                <span>Verified: <strong>{identityRepair.verified}</strong></span>
                <span>Already current: <strong>{identityRepair.alreadyCurrent}</strong></span>
                <span>Changed: <strong>{identityRepair.changed}</strong></span>
                <span>Reconciled: <strong>{identityRepair.reconciled}</strong></span>
                <span>Failed: <strong className={identityRepair.failed ? "text-red-600" : ""}>{identityRepair.failed}</strong></span>
                <span>Unresolved: <strong className={identityRepair.unresolved ? "text-amber-600" : ""}>{identityRepair.unresolved}</strong></span>
              </div>
              <div className="text-xs text-muted-foreground">
                Started {new Date(identityRepair.startedAt).toLocaleString()}
                {identityRepair.finishedAt && ` · Finished ${new Date(identityRepair.finishedAt).toLocaleString()}`}
                {" · "}Environment {identityRepair.environment}
              </div>
              {identityRepair.lastError && (
                <div className="text-xs text-red-600 break-words" data-testid="oxio-identity-repair-error">
                  Last error: {identityRepair.lastError}
                </div>
              )}
            </div>
          ) : (
            <div className="text-sm text-muted-foreground">No Identity Repair run has been recorded yet.</div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between">
          <div>
            <CardTitle>Backfill</CardTitle>
            <CardDescription>Provision pre-existing users that have no Dot ID yet.</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              onClick={() => backfillMutation.mutate()}
              disabled={backfillMutation.isPending || backfill.running}
              data-testid="oxio-backfill"
            >
              {backfill.running ? "Running…" : "Start Backfill"}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {backfill.total > 0 ? (
            <div className="space-y-2 text-sm">
              <div>
                Progress: {backfill.processed}/{backfill.total} (linked {backfill.linked}, failed{" "}
                {backfill.failed})
              </div>
              {backfill.startedAt && (
                <div className="text-xs text-muted-foreground">
                  Started {new Date(backfill.startedAt).toLocaleString()}
                  {backfill.finishedAt && ` · Finished ${new Date(backfill.finishedAt).toLocaleString()}`}
                </div>
              )}
              {backfill.lastError && (
                <div className="text-xs text-red-600">Last error: {backfill.lastError}</div>
              )}
            </div>
          ) : (
            <div className="text-sm text-muted-foreground">No backfill has been run yet.</div>
          )}

        </CardContent>
      </Card>
    </div>
  );
}

function StatCard({ label, value, tone }: { label: string; value: number; tone?: "green" | "amber" | "red" }) {
  const color =
    tone === "green"
      ? "text-green-700"
      : tone === "amber"
      ? "text-amber-700"
      : tone === "red"
      ? "text-red-700"
      : "text-foreground";
  return (
    <div className="border rounded-md p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-2xl font-bold ${color}`}>{value}</div>
    </div>
  );
}

const DEVELOPER_GUIDE_SECTIONS = [
  {
    id: "welcome",
    title: "Welcome & Onboarding",
    icon: Compass,
    description: "Dot BrandVNO lets your team run telecom like software — spin up branded mobile service with a small set of REST endpoints, then operate it like any other API-driven product. Every new partner moves through the same path: get keys, integrate in sandbox, run the launch checklist, then flip to production with your CSM. You're never doing this alone — Customer Success, a shared Slack channel, and the 24/7 NOC are part of the package.",
    videoUrl: "",
    tips: [
      "Start in sandbox: every endpoint behaves the same as production but with no real billing or carrier impact",
      "Bookmark this Guide tab — every other Developer Portal section is summarized here in one walkthrough",
      "Confirm your CSM and shared Slack channel are set up on day one so escalations are fast",
      "Use the Launch Checks tab as your single source of truth for go-live readiness",
    ],
  },
  {
    id: "about",
    title: "About / API Reference",
    icon: BookOpen,
    description: "The About tab is the partner-facing reference for the BrandVNO API. It is non-public and gated to authenticated admins, so it's the right place to share endpoint shapes, auth requirements, and environment URLs with your engineering team. All traffic is HTTPS with TLS 1.2 or higher; both sandbox and production use the same request shapes so code written against sandbox runs unchanged in production.",
    videoUrl: "",
    tips: [
      "Treat sandbox and production as identical contracts — only the base URL and credentials change",
      "Always send requests over HTTPS with TLS 1.2 or higher; plain HTTP is rejected",
      "Pull the OpenAPI spec or Postman collection from the Swagger tab when onboarding a new engineer",
      "Bookmark the About tab as the single internal reference — it stays in sync with what's actually deployed",
    ],
  },
  {
    id: "quickstart",
    title: "Quickstart",
    icon: Code,
    description: "The Quickstart walks a partner engineer from zero to a live line in three calls: create the end user, activate the line, and fetch the line details. Each call is idempotent when you pass an idempotency key, so retries are safe. Response shapes are stable and documented inline so you can wire up your own data model immediately.",
    videoUrl: "",
    tips: [
      "Always send an Idempotency-Key header on POSTs — retries on network errors then become safe",
      "Capture the user_id from create-user and the line_id from activate-line; you'll need both for every follow-up call",
      "Run the three-call flow in sandbox end-to-end before writing any production integration code",
      "Keep request and response samples in your own runbook so support tickets are easy to triage",
    ],
  },
  {
    id: "swagger",
    title: "Swagger / OpenAPI",
    icon: FileText,
    description: "The Swagger tab exposes the interactive OpenAPI explorer plus the raw OpenAPI 3.0 JSON. Use the in-browser UI to try requests with your real credentials, or download the spec to generate typed clients in any language your stack uses.",
    videoUrl: "",
    tips: [
      "Use the in-browser Try-It-Out to validate auth before writing any client code",
      "Download the raw OpenAPI JSON to generate typed clients (openapi-generator, orval, etc.)",
      "Keep your generated client pinned to a spec version so contract changes show up in code review",
      "The OpenAPI endpoint is admin-only — never embed it in a public-facing site",
    ],
  },
  {
    id: "keys",
    title: "API Keys & Credentials",
    icon: Key,
    description: "API credentials are scoped per brand and per environment. Each brand has its own client ID, client secret, API key, and auth token, with separate values for dev, staging, sandbox, and production. Treat these as production secrets the moment they're issued: store them in your secret manager, never in git, and rotate them on a schedule.",
    videoUrl: "",
    tips: [
      "Store every credential in your secret manager; never commit them to a repo or paste in chat",
      "Rotate keys on a schedule (quarterly is a sensible default) and immediately if anyone leaves the team",
      "Use the environment toggle to swap dev → staging → sandbox → production — never mix credentials across envs",
      "If a key is exposed, rotate first and investigate second; we'll help you audit downstream usage",
    ],
  },
  {
    id: "tests",
    title: "Tests Checklist",
    icon: ClipboardList,
    description: "The Tests tab is a brand-scoped pre-launch suite covering every category that matters for a real launch: authentication, subscriber lifecycle, phone numbers, eSIM, porting, usage, webhooks, and error handling. Track pass/fail per case so your launch report is defensible to compliance and to your CSM.",
    videoUrl: "",
    tips: [
      "Run the suite per brand — each brand has its own credentials and its own pass/fail history",
      "Don't skip the error-handling cases; they're how you discover misconfigured retry logic",
      "Add tester notes on every failure so the next engineer knows what was tried",
      "Re-run the suite after any credential rotation or environment swap",
    ],
  },
  {
    id: "audit",
    title: "API Audit",
    icon: ListChecks,
    description: "API Audit gives you a live diff between the backend routes that are actually deployed and what the OpenAPI spec advertises. Use it to spot drift before partners do — undocumented endpoints, deprecated routes, or auth mismatches. The audit refreshes weekly so you always have a current picture.",
    videoUrl: "",
    tips: [
      "Investigate any endpoint flagged as undocumented before it ships to a partner",
      "Drift is normal between releases — fix it on the next sprint, not in a hotfix",
      "Weekly refresh runs automatically; trigger it manually if you just deployed a release",
      "Export the audit as your weekly partner-readiness report",
    ],
  },
  {
    id: "oxio",
    title: "Dot Integration",
    icon: Workflow,
    description: "The Dot Integration tab monitors end-user sync between this platform and the Dot core. When you create a subscriber here, it should appear in Dot within the sandbox provisioning window. This panel surfaces drift and lets you re-sync without filing a ticket.",
    videoUrl: "",
    tips: [
      "Sandbox provisioning is fast but not instant — give it a minute before declaring drift",
      "If a subscriber is missing on the Dot side, re-sync from this panel before escalating",
      "Watch this tab during your first production cutover; it's the fastest signal that something is off",
      "Persistent drift (more than a few records) is a CSM escalation, not a self-heal",
    ],
  },
  {
    id: "launch-checks",
    title: "Launch Checks",
    icon: Rocket,
    description: "Launch Checks are the gates your brand has to clear before going live: wholesale agreements signed, regulatory filings in place, connectivity tested across networks, and operational runbooks reviewed. Every gate has an owner and a status — nothing flips to production until they're all green.",
    videoUrl: "",
    tips: [
      "Don't mark a gate green on faith — attach the artifact (signed PDF, test result, runbook link)",
      "Wholesale and regulatory gates have the longest lead time; start them first",
      "Connectivity gates should be re-run after any network or carrier-side change",
      "Your CSM signs off on the final go-live; book that meeting once all gates are green",
    ],
  },
  {
    id: "going-live",
    title: "Going Live with Dot",
    icon: GraduationCap,
    description: "Going live is when telecom stops being an integration project and starts being an operational one. You'll have three escalation paths: your CSM for product and roadmap questions, the SLA email for service-impacting incidents, and the 24/7 NOC for live outages. Webhook reliability and post-launch monitoring through WNOC are the two habits that make day-two operations smooth.",
    videoUrl: "",
    tips: [
      "Save all three escalation paths — CSM, SLA email, NOC 24/7 — in your team's incident runbook",
      "Webhooks are at-least-once: make every handler idempotent on the event ID",
      "Watch WNOC daily for the first two weeks post-launch to learn your baseline",
      "Schedule a 30-day post-launch review with your CSM to lock in any process gaps",
    ],
  },
];

function DeveloperGuide() {
  const [activeSection, setActiveSection] = useState(DEVELOPER_GUIDE_SECTIONS[0].id);
  const currentSection = DEVELOPER_GUIDE_SECTIONS.find((s) => s.id === activeSection) || DEVELOPER_GUIDE_SECTIONS[0];
  const HeaderIcon = currentSection.icon;
  return (
    <Card data-testid="developer-guide">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-indigo-600" />
          Developer Portal Guide
        </CardTitle>
        <CardDescription>
          A partner-first walkthrough of every Developer Portal section, the BrandVNO API, and the path to launch.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col md:flex-row gap-4 md:gap-6 min-h-[520px]">
          <div className="md:w-60 md:border-r md:pr-4 space-y-1 hidden md:block">
            {DEVELOPER_GUIDE_SECTIONS.map((section) => {
              const Icon = section.icon;
              const active = section.id === activeSection;
              return (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => setActiveSection(section.id)}
                  data-testid={`guide-section-${section.id}`}
                  className={`w-full text-left px-3 py-2.5 rounded-lg text-sm flex items-center gap-2.5 transition-colors ${
                    active
                      ? "bg-indigo-600 text-white font-medium"
                      : "hover:bg-muted text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{section.title}</span>
                </button>
              );
            })}
          </div>

          <div className="flex-1 space-y-6">
            <div className="md:hidden">
              <Select value={activeSection} onValueChange={setActiveSection}>
                <SelectTrigger data-testid="guide-section-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DEVELOPER_GUIDE_SECTIONS.map((section) => (
                    <SelectItem key={section.id} value={section.id}>
                      {section.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <h3 className="text-lg font-bold flex items-center gap-2 mb-3">
                <HeaderIcon className="h-5 w-5 text-indigo-600" />
                {currentSection.title}
              </h3>
              <p className="text-sm text-muted-foreground leading-relaxed">{currentSection.description}</p>
            </div>

            <div className="rounded-xl overflow-hidden border bg-black aspect-video flex items-center justify-center relative">
              <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-black/60" />
              <div className="text-center z-10">
                <div className="w-16 h-16 rounded-full bg-indigo-600/90 flex items-center justify-center mx-auto mb-3 shadow-lg">
                  <Play className="h-7 w-7 text-white ml-1" />
                </div>
                <p className="text-white/90 text-sm font-medium">Video Tutorial</p>
                <p className="text-white/50 text-xs mt-1">Coming soon</p>
              </div>
            </div>

            <div className="space-y-3">
              <h4 className="text-sm font-bold flex items-center gap-2">
                <Info className="h-4 w-4 text-blue-500" />
                Tips & Best Practices
              </h4>
              <div className="space-y-2">
                {currentSection.tips.map((tip, index) => (
                  <div
                    key={index}
                    className="flex items-start gap-3 p-3 rounded-lg bg-blue-50/50 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/30"
                    data-testid={`guide-tip-${currentSection.id}-${index}`}
                  >
                    <ChevronRight className="h-4 w-4 text-blue-500 mt-0.5 shrink-0" />
                    <span className="text-sm text-foreground">{tip}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminDevelopers() {
  const [activeTab, setActiveTab] = useState("api-reference");
  const { t } = useLanguage();

  const { data: brands = [] } = useQuery<Brand[]>({
    queryKey: ["/api/admin/brands"],
  });

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-950 dark:to-slate-900 p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4 mr-1" />
              Back to Admin
            </Button>
          </Link>
        </div>

        <div className="flex items-center gap-3 mb-2">
          <Code className="h-7 w-7 text-indigo-600" />
          <h1 className="text-3xl font-bold text-foreground">Developer Portal</h1>
          <Badge variant="outline" className="ml-2">Admin Only</Badge>
        </div>
        <p className="text-muted-foreground mb-6 ml-10">
          Dot BrandVNO API reference, quickstart guide, API credentials, tests, and launch readiness checks.
        </p>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className="flex flex-wrap w-full max-w-4xl h-auto gap-1 p-1">
            <TabsTrigger value="api-reference" className="flex items-center gap-1 text-xs">
              <BookOpen className="h-3.5 w-3.5" />
              About
            </TabsTrigger>
            <TabsTrigger value="guide" className="flex items-center gap-1 text-xs" data-testid="tab-guide">
              <BookOpen className="h-3.5 w-3.5" />
              Guide
            </TabsTrigger>
            <TabsTrigger value="quickstart" className="flex items-center gap-1 text-xs">
              <Code className="h-3.5 w-3.5" />
              Quickstart
            </TabsTrigger>
            <TabsTrigger value="swagger" className="flex items-center gap-1 text-xs">
              <FileText className="h-3.5 w-3.5" />
              Swagger
            </TabsTrigger>
            <TabsTrigger value="oxio-specs" className="flex items-center gap-1 text-xs" data-testid="tab-oxio-specs">
              <FileText className="h-3.5 w-3.5" />
              Dot API Specs
            </TabsTrigger>
            <TabsTrigger value="tmf-overview" className="flex items-center gap-1 text-xs" data-testid="tab-tmf-overview">
              <BookOpen className="h-3.5 w-3.5" />
              TMF API Overview
            </TabsTrigger>
            <TabsTrigger value="api-keys" className="flex items-center gap-1 text-xs">
              <Key className="h-3.5 w-3.5" />
              Keys
            </TabsTrigger>
            <TabsTrigger value="tests" className="flex items-center gap-1 text-xs">
              <ClipboardList className="h-3.5 w-3.5" />
              Tests
            </TabsTrigger>
            <TabsTrigger value="api-audit" className="flex items-center gap-1 text-xs" data-testid="tab-api-audit">
              <ListChecks className="h-3.5 w-3.5" />
              API Audit
            </TabsTrigger>
            <TabsTrigger value="code-deployments" className="flex items-center gap-1 text-xs" data-testid="tab-code-deployments">
              <RocketIcon className="h-3.5 w-3.5" />
              {t("developers.codeDeployments.tab")}
            </TabsTrigger>
            <TabsTrigger value="oxio" className="flex items-center gap-1 text-xs" data-testid="tab-oxio">
              Dot Integration
            </TabsTrigger>
            <TabsTrigger value="launch-checks" className="flex items-center gap-1 text-xs">
              <Rocket className="h-3.5 w-3.5" />
              Launch Checks
            </TabsTrigger>
          </TabsList>

          <TabsContent value="api-reference" className="space-y-6">
            <DeveloperReadme />
            <ApiReferenceTab />
          </TabsContent>

          <TabsContent value="guide">
            <DeveloperGuide />
          </TabsContent>

          <TabsContent value="quickstart">
            <QuickstartTab />
          </TabsContent>

          <TabsContent value="swagger">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <FileText className="h-5 w-5 text-orange-500" />
                  Swagger / OpenAPI Documentation
                </CardTitle>
                <CardDescription className="mt-1">
                  Access the interactive API documentation and OpenAPI specification.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-4 md:grid-cols-2">
                  <Card className="border-2 border-dashed">
                    <CardContent className="p-6 text-center">
                      <FileText className="h-10 w-10 mx-auto mb-3 text-orange-500" />
                      <h3 className="font-semibold text-foreground mb-2">Swagger UI</h3>
                      <p className="text-sm text-muted-foreground mb-4">Interactive API explorer with try-it-out capability.</p>
                      <a href="/api-docs" target="_blank" rel="noopener noreferrer">
                        <Button variant="outline">
                          <ExternalLink className="h-4 w-4 mr-2" />
                          Open Swagger UI
                        </Button>
                      </a>
                      <p className="text-xs text-muted-foreground mt-2">Internal — requires authentication</p>
                    </CardContent>
                  </Card>
                  <Card className="border-2 border-dashed">
                    <CardContent className="p-6 text-center">
                      <Code className="h-10 w-10 mx-auto mb-3 text-blue-500" />
                      <h3 className="font-semibold text-foreground mb-2">OpenAPI Specification</h3>
                      <p className="text-sm text-muted-foreground mb-4">Raw OpenAPI 3.0 JSON specification (admin-only endpoint).</p>
                      <a href="/api/admin/docs/openapi" target="_blank" rel="noopener noreferrer">
                        <Button variant="outline">
                          <ExternalLink className="h-4 w-4 mr-2" />
                          View OpenAPI JSON
                        </Button>
                      </a>
                      <p className="text-xs text-muted-foreground mt-2">Non-public — admin access required</p>
                    </CardContent>
                  </Card>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="oxio-specs">
            <OxioApiSpecsTab />
          </TabsContent>

          <TabsContent value="tmf-overview">
            <TmfApiOverview />
          </TabsContent>

          <TabsContent value="api-keys">
            <Card>
              <CardContent className="p-6">
                <ApiKeyConfigSection brands={brands} />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="tests">
            <TestChecklistSection brands={brands} />
          </TabsContent>

          <TabsContent value="api-audit">
            <ApiAuditTab />
          </TabsContent>

          <TabsContent value="code-deployments">
            <SharedCodeDeploymentsView authorized />
          </TabsContent>

          <TabsContent value="oxio">
            <OxioIntegrationPanel />
          </TabsContent>

          <TabsContent value="launch-checks">
            <LaunchChecksSection />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
