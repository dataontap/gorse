import { useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import {
  ArrowLeft,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  ShieldX,
  Database,
  Key,
  Plug,
  ClipboardCopy,
  Check,
  Loader2,
  Wrench,
  History,
  AlertTriangle,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";

type SecretResult = {
  name: string;
  category: string;
  required: boolean;
  description: string;
  present: boolean;
};

type SchemaDriftRow = {
  table: string;
  status: "ok" | "missing-table" | "missing-columns" | "extra-table";
  missingColumns: string[];
  extraColumns: string[];
  fixSQL?: string;
};

type SchemaFixAuditEntry = {
  at: string;
  actorId: string | null;
  actorEmail: string | null;
  table: string;
  status: "missing-table" | "missing-columns";
  statements: string[];
  ok: boolean;
  error?: string;
  durationMs: number;
};

type SchemaFixResponse = {
  ok: boolean;
  applied: string[];
  error?: string;
  drift: ReleaseGateReport["schema"];
};

type IntegrationResult = {
  name: string;
  ok: boolean;
  latencyMs: number;
  message: string;
  skipped?: boolean;
};

type ReleaseGateReport = {
  generatedAt: string;
  environment: string;
  secrets: SecretResult[];
  schema: {
    declaredCount: number;
    liveCount: number;
    rows: SchemaDriftRow[];
    ok: boolean;
  };
  migration: {
    ok: boolean;
    statementCount: number;
    statements: string[];
    error?: string;
    durationMs: number;
  };
  integrations: IntegrationResult[];
  score: {
    total: number;
    max: number;
    secrets: { points: number; max: number };
    schema: { points: number; max: number };
    integrations: { points: number; max: number };
    migration: { points: number; max: number };
    verdict: "green" | "yellow" | "red";
  };
  releaseNote: string;
};

type RunSectionState = {
  key: string;
  label: string;
  status: "pending" | "running" | "done" | "failed";
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  error?: string;
};

type ReleaseGateRunState = {
  status: "idle" | "running" | "done" | "failed";
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  sections: RunSectionState[];
};

type ReleaseGateStatus = {
  run: ReleaseGateRunState;
  report: ReleaseGateReport | null;
};

function VerdictBadge({ verdict }: { verdict: "green" | "yellow" | "red" }) {
  if (verdict === "green") {
    return (
      <Badge className="bg-emerald-500 hover:bg-emerald-600 text-white" data-testid="verdict-badge">
        <ShieldCheck className="w-4 h-4 mr-1" /> GREEN — Safe to deploy
      </Badge>
    );
  }
  if (verdict === "yellow") {
    return (
      <Badge className="bg-amber-500 hover:bg-amber-600 text-white" data-testid="verdict-badge">
        <ShieldAlert className="w-4 h-4 mr-1" /> YELLOW — Review issues
      </Badge>
    );
  }
  return (
    <Badge className="bg-red-600 hover:bg-red-700 text-white" data-testid="verdict-badge">
      <ShieldX className="w-4 h-4 mr-1" /> RED — Do not deploy
    </Badge>
  );
}

function ScoreBar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const color = pct >= 90 ? "bg-emerald-500" : pct >= 60 ? "bg-amber-500" : "bg-red-500";
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs">
        <span className="font-medium">{label}</span>
        <span className="font-mono text-muted-foreground">
          {value} / {max}
        </span>
      </div>
      <div className="h-2 w-full bg-muted rounded-full overflow-hidden">
        <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function AdminReleaseGate() {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const [pendingFix, setPendingFix] = useState<SchemaDriftRow | null>(null);

  const { data: status, isLoading, error } = useQuery<ReleaseGateStatus>({
    queryKey: ["/api/admin/release-gate/status"],
    refetchInterval: (query) =>
      query.state.data?.run?.status === "running" ? 2500 : false,
  });

  const data = status?.report ?? undefined;
  const run = status?.run;
  const isRunning = run?.status === "running";

  const { data: auditData, refetch: refetchAudit } = useQuery<{ entries: SchemaFixAuditEntry[] }>({
    queryKey: ["/api/admin/release-gate/schema-fix/audit"],
    staleTime: 30 * 1000,
  });

  const startRunMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/release-gate/start");
      return (await res.json()) as { started: boolean; run: ReleaseGateRunState };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/release-gate/status"] });
      if (result.started) {
        toast({ title: "Checks started", description: "Running all release-gate checks in the background." });
      } else {
        toast({ title: "Checks already running", description: "Joining the run already in progress." });
      }
    },
    onError: (err: any) => {
      toast({
        variant: "destructive",
        title: "Could not start checks",
        description: err?.message ?? "Unknown error",
      });
    },
  });

  const applyFixMutation = useMutation({
    mutationFn: async (table: string) => {
      const res = await apiRequest("POST", "/api/admin/release-gate/schema-fix", { table });
      return (await res.json()) as SchemaFixResponse;
    },
    onSuccess: (result, table) => {
      // Patch the cached release-gate report with the fresh drift snapshot so
      // the operator sees the new state without waiting for a full re-run.
      const current = queryClient.getQueryData<ReleaseGateStatus>(["/api/admin/release-gate/status"]);
      if (current?.report && result.drift) {
        queryClient.setQueryData(["/api/admin/release-gate/status"], {
          ...current,
          report: { ...current.report, schema: result.drift },
        });
      }
      refetchAudit();
      if (result.ok) {
        toast({
          title: `Applied fix to ${table}`,
          description: `${result.applied.length} statement${result.applied.length === 1 ? "" : "s"} executed.`,
        });
      } else {
        toast({
          variant: "destructive",
          title: `Fix rolled back for ${table}`,
          description: result.error ?? "Unknown error",
        });
      }
      setPendingFix(null);
    },
    onError: (err: any) => {
      toast({
        variant: "destructive",
        title: "Schema fix failed",
        description: err?.message ?? "Unknown error",
      });
      setPendingFix(null);
    },
  });

  const handleRun = () => {
    startRunMutation.mutate();
  };

  const isFetching = startRunMutation.isPending || isRunning;
  const isApplying = applyFixMutation.isPending;

  const handleCopyReleaseNote = async () => {
    if (!data?.releaseNote) return;
    await navigator.clipboard.writeText(data.releaseNote);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    toast({ title: "Release note copied" });
  };

  return (
    <div className="min-h-screen bg-background">
      <div className="border-b border-border">
        <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link href="/admin">
              <Button variant="ghost" size="sm" data-testid="button-back-admin">
                <ArrowLeft className="w-4 h-4 mr-1" /> Admin
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold flex items-center gap-2">
                <ShieldCheck className="w-6 h-6 text-emerald-500" />
                Release Gate
              </h1>
              <p className="text-sm text-muted-foreground">
                Pre-deploy health: schema drift, migration dry-run, secrets, and integration smoke tests.
              </p>
            </div>
          </div>
          <Button onClick={handleRun} disabled={isFetching} data-testid="button-run-checks">
            {isFetching ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4 mr-2" />
            )}
            {isRunning ? "Checks running…" : "Run all checks"}
          </Button>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-6 space-y-6">
        {error && (
          <Card className="border-red-500">
            <CardHeader>
              <CardTitle className="text-red-600">Failed to load release gate status</CardTitle>
              <CardDescription>{(error as Error).message}</CardDescription>
            </CardHeader>
          </Card>
        )}

        {isLoading && (
          <Card>
            <CardContent className="py-12 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
              <span className="ml-2 text-sm text-muted-foreground">Loading…</span>
            </CardContent>
          </Card>
        )}

        {run?.status === "failed" && (
          <Card className="border-red-500" data-testid="card-run-failed">
            <CardHeader>
              <CardTitle className="text-red-600 flex items-center gap-2">
                <AlertTriangle className="w-5 h-5" /> Last run failed
              </CardTitle>
              <CardDescription>
                {run.error ?? "Unknown error"}
                {run.finishedAt ? ` · ${new Date(run.finishedAt).toLocaleString()}` : ""}
              </CardDescription>
            </CardHeader>
          </Card>
        )}

        {isRunning && run && (
          <Card data-testid="card-run-progress">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Loader2 className="w-5 h-5 animate-spin" /> Running checks…
              </CardTitle>
              <CardDescription>
                Started {run.startedAt ? new Date(run.startedAt).toLocaleTimeString() : ""}. This can take a minute
                or two — the page updates automatically as each check finishes.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {run.sections.map((s) => (
                  <div
                    key={s.key}
                    className="flex items-center gap-2 text-sm border rounded-md px-3 py-2"
                    data-testid={`progress-section-${s.key}`}
                  >
                    {s.status === "done" && <Check className="w-4 h-4 text-emerald-500 shrink-0" />}
                    {s.status === "failed" && <AlertTriangle className="w-4 h-4 text-red-500 shrink-0" />}
                    {s.status === "running" && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground shrink-0" />}
                    {s.status === "pending" && <span className="w-4 h-4 rounded-full border border-muted-foreground/40 shrink-0" />}
                    <span className="flex-1 truncate">{s.label}</span>
                    <span className="text-xs text-muted-foreground font-mono">
                      {s.status === "done" && s.durationMs != null ? `${(s.durationMs / 1000).toFixed(1)}s` : ""}
                      {s.status === "failed" ? "failed" : ""}
                    </span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {!isLoading && !data && !isRunning && (
          <Card data-testid="card-no-report">
            <CardContent className="py-12 flex flex-col items-center justify-center gap-3">
              <ShieldCheck className="w-8 h-8 text-muted-foreground" />
              <div className="text-sm text-muted-foreground">
                No report yet — run the checks to generate one.
              </div>
              <Button onClick={handleRun} disabled={isFetching} data-testid="button-run-checks-empty">
                <RefreshCw className="w-4 h-4 mr-2" /> Run all checks
              </Button>
            </CardContent>
          </Card>
        )}

        {data && (
          <>
            {/* Verdict panel */}
            <Card data-testid="card-verdict">
              <CardHeader>
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      Completeness Score
                      <span className="text-3xl font-bold ml-2" data-testid="text-total-score">
                        {data.score.total}
                      </span>
                      <span className="text-base text-muted-foreground">/ {data.score.max}</span>
                    </CardTitle>
                    <CardDescription>
                      Generated {new Date(data.generatedAt).toLocaleString()} · environment{" "}
                      <code>{data.environment}</code>
                    </CardDescription>
                  </div>
                  <VerdictBadge verdict={data.score.verdict} />
                </div>
              </CardHeader>
              <CardContent className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <ScoreBar value={data.score.secrets.points} max={data.score.secrets.max} label="Secrets" />
                <ScoreBar value={data.score.schema.points} max={data.score.schema.max} label="Schema" />
                <ScoreBar value={data.score.integrations.points} max={data.score.integrations.max} label="Integrations" />
                <ScoreBar value={data.score.migration.points} max={data.score.migration.max} label="Migration dry-run" />
              </CardContent>
            </Card>

            {/* Release note */}
            <Card data-testid="card-release-note">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Release note draft</CardTitle>
                    <CardDescription>Markdown summary you can paste into your release ticket or PR.</CardDescription>
                  </div>
                  <Button size="sm" variant="outline" onClick={handleCopyReleaseNote} data-testid="button-copy-release-note">
                    {copied ? <Check className="w-4 h-4 mr-1" /> : <ClipboardCopy className="w-4 h-4 mr-1" />}
                    {copied ? "Copied" : "Copy markdown"}
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <pre className="bg-muted/50 p-4 rounded-md text-xs overflow-x-auto whitespace-pre-wrap" data-testid="pre-release-note">
                  {data.releaseNote}
                </pre>
              </CardContent>
            </Card>

            <Tabs defaultValue="schema" className="w-full">
              <TabsList className="grid w-full max-w-2xl grid-cols-3">
                <TabsTrigger value="schema" data-testid="tab-schema">
                  <Database className="w-4 h-4 mr-2" /> Schema & Migrations
                </TabsTrigger>
                <TabsTrigger value="secrets" data-testid="tab-secrets">
                  <Key className="w-4 h-4 mr-2" /> Secrets
                </TabsTrigger>
                <TabsTrigger value="integrations" data-testid="tab-integrations">
                  <Plug className="w-4 h-4 mr-2" /> Integrations
                </TabsTrigger>
              </TabsList>

              {/* Schema & Migrations */}
              <TabsContent value="schema">
                <Card>
                  <CardHeader>
                    <CardTitle>Schema drift</CardTitle>
                    <CardDescription>
                      {data.schema.declaredCount} tables declared in <code>shared/schema.ts</code>;{" "}
                      {data.schema.liveCount} present in live DB.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="border rounded-md max-h-[32rem] overflow-y-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Table</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>Details</TableHead>
                            <TableHead className="w-32">Action</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {data.schema.rows.map((row) => {
                            const fixable = row.status === "missing-table" || row.status === "missing-columns";
                            return (
                              <TableRow key={row.table} data-testid={`row-schema-${row.table}`}>
                                <TableCell className="font-mono text-xs align-top pt-3">{row.table}</TableCell>
                                <TableCell className="align-top pt-3">
                                  {row.status === "ok" && (
                                    <Badge variant="outline" className="text-emerald-600 border-emerald-600">
                                      OK
                                    </Badge>
                                  )}
                                  {row.status === "missing-table" && (
                                    <Badge variant="destructive">Missing table</Badge>
                                  )}
                                  {row.status === "missing-columns" && (
                                    <Badge variant="destructive">Missing columns</Badge>
                                  )}
                                  {row.status === "extra-table" && (
                                    <Badge variant="secondary">Extra table</Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-xs text-muted-foreground align-top pt-3">
                                  <div>
                                    {row.status === "missing-columns" && (
                                      <span className="font-mono">{row.missingColumns.join(", ")}</span>
                                    )}
                                    {row.status === "missing-table" && "Whole table needs to be created"}
                                    {row.status === "extra-table" && "Present in DB but not in schema"}
                                    {row.status === "ok" && "—"}
                                  </div>
                                  {fixable && row.fixSQL && (
                                    <details className="mt-2" data-testid={`details-fix-${row.table}`}>
                                      <summary className="cursor-pointer text-xs font-medium text-foreground">
                                        View remediation SQL
                                      </summary>
                                      <pre className="mt-2 max-h-48 overflow-auto bg-muted/60 p-2 rounded text-[11px] font-mono whitespace-pre-wrap">
                                        {row.fixSQL}
                                      </pre>
                                    </details>
                                  )}
                                  {fixable && !row.fixSQL && (
                                    <div className="mt-2 flex items-center gap-1 text-amber-600">
                                      <AlertTriangle className="w-3 h-3" />
                                      Could not auto-generate SQL — fix manually.
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell className="align-top pt-2">
                                  {fixable && row.fixSQL && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => setPendingFix(row)}
                                      disabled={isApplying}
                                      data-testid={`button-apply-fix-${row.table}`}
                                    >
                                      <Wrench className="w-3 h-3 mr-1" />
                                      Apply fix
                                    </Button>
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

                {/* Schema-fix audit log */}
                <Card className="mt-4" data-testid="card-schema-fix-audit">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <History className="w-4 h-4" />
                      Schema-fix audit log
                    </CardTitle>
                    <CardDescription>
                      Every "Apply fix" attempt is wrapped in BEGIN/COMMIT and recorded here (in-memory ring of the
                      last 200, also persisted to <code>logs/release-gate-fixes.log</code>).
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {!auditData?.entries?.length ? (
                      <div className="text-sm text-muted-foreground py-4 text-center">
                        No schema fixes have been applied yet.
                      </div>
                    ) : (
                      <div className="border rounded-md max-h-72 overflow-y-auto">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>When</TableHead>
                              <TableHead>Actor</TableHead>
                              <TableHead>Table</TableHead>
                              <TableHead>Result</TableHead>
                              <TableHead>Statements</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {auditData.entries.map((entry, idx) => (
                              <TableRow key={`${entry.at}-${idx}`} data-testid={`row-audit-${idx}`}>
                                <TableCell className="text-xs whitespace-nowrap">
                                  {new Date(entry.at).toLocaleString()}
                                </TableCell>
                                <TableCell className="text-xs">
                                  {entry.actorEmail ?? entry.actorId ?? "unknown"}
                                </TableCell>
                                <TableCell className="font-mono text-xs">{entry.table}</TableCell>
                                <TableCell>
                                  {entry.ok ? (
                                    <Badge className="bg-emerald-500 text-white">OK</Badge>
                                  ) : (
                                    <Badge variant="destructive">Rolled back</Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-xs text-muted-foreground">
                                  <details>
                                    <summary className="cursor-pointer">
                                      {entry.statements.length} statement
                                      {entry.statements.length === 1 ? "" : "s"} ({entry.durationMs}ms)
                                    </summary>
                                    <pre className="mt-2 max-h-48 overflow-auto bg-muted/60 p-2 rounded text-[11px] font-mono whitespace-pre-wrap">
                                      {entry.statements.map((s, i) => `-- [${i + 1}]\n${s};`).join("\n\n")}
                                    </pre>
                                    {entry.error && (
                                      <div className="mt-2 text-red-600">Error: {entry.error}</div>
                                    )}
                                  </details>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card className="mt-4" data-testid="card-migration-dryrun">
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle>Migration dry-run</CardTitle>
                        <CardDescription>
                          {data.migration.ok ? "Succeeded" : "Failed"} · {data.migration.statementCount} statements ·{" "}
                          {data.migration.durationMs}ms · all changes rolled back
                        </CardDescription>
                      </div>
                      <Badge
                        className={
                          data.migration.ok
                            ? "bg-emerald-500 text-white"
                            : "bg-red-600 text-white"
                        }
                      >
                        {data.migration.ok ? "OK" : "FAILED"}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent>
                    {data.migration.error && (
                      <div className="mb-3 p-3 rounded bg-red-50 dark:bg-red-950/30 text-sm text-red-600">
                        {data.migration.error}
                      </div>
                    )}
                    <details>
                      <summary className="cursor-pointer text-sm font-medium">
                        View captured SQL ({data.migration.statementCount} statements)
                      </summary>
                      <pre className="mt-2 max-h-96 overflow-auto bg-muted/50 p-3 rounded text-[11px] font-mono whitespace-pre-wrap">
                        {data.migration.statements.map((s, i) => `-- [${i + 1}]\n${s};`).join("\n\n")}
                      </pre>
                    </details>
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Secrets */}
              <TabsContent value="secrets">
                <Card>
                  <CardHeader>
                    <CardTitle>Secrets snapshot</CardTitle>
                    <CardDescription>
                      Environment variables read by the running process. Required values that are missing reduce the
                      Completeness score.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="border rounded-md">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Variable</TableHead>
                            <TableHead>Category</TableHead>
                            <TableHead>Required</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>Description</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {data.secrets.map((s) => (
                            <TableRow key={s.name} data-testid={`row-secret-${s.name}`}>
                              <TableCell className="font-mono text-xs">{s.name}</TableCell>
                              <TableCell>
                                <Badge variant="outline" className="text-xs uppercase">
                                  {s.category}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                {s.required ? (
                                  <Badge variant="destructive" className="text-xs">
                                    Required
                                  </Badge>
                                ) : (
                                  <Badge variant="secondary" className="text-xs">
                                    Optional
                                  </Badge>
                                )}
                              </TableCell>
                              <TableCell>
                                {s.present ? (
                                  <Badge className="bg-emerald-500 text-white">Present</Badge>
                                ) : (
                                  <Badge variant="destructive">Missing</Badge>
                                )}
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">{s.description}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Integrations */}
              <TabsContent value="integrations">
                <Card>
                  <CardHeader>
                    <CardTitle>Integration smoke tests</CardTitle>
                    <CardDescription>Each check ran with a per-call timeout. Latency includes network round-trip.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="border rounded-md">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Integration</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>Latency</TableHead>
                            <TableHead>Message / Error</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {data.integrations.map((i) => (
                            <TableRow key={i.name} data-testid={`row-integration-${i.name}`}>
                              <TableCell className="font-medium">{i.name}</TableCell>
                              <TableCell>
                                {i.skipped ? (
                                  <Badge variant="outline">Skipped</Badge>
                                ) : i.ok ? (
                                  <Badge className="bg-emerald-500 text-white">OK</Badge>
                                ) : (
                                  <Badge variant="destructive">Failed</Badge>
                                )}
                              </TableCell>
                              <TableCell className="font-mono text-xs">{i.latencyMs}ms</TableCell>
                              <TableCell className="text-xs text-muted-foreground">{i.message}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          </>
        )}
      </div>

      <AlertDialog
        open={!!pendingFix}
        onOpenChange={(open) => {
          if (!open && !isApplying) setPendingFix(null);
        }}
      >
        <AlertDialogContent data-testid="dialog-confirm-apply-fix">
          <AlertDialogHeader>
            <AlertDialogTitle>
              Apply schema fix to <code>{pendingFix?.table}</code>?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  The following SQL will run inside a single <code>BEGIN/COMMIT</code> transaction. If any
                  statement fails the entire change is rolled back. The applied SQL is recorded in the
                  schema-fix audit log.
                </p>
                <pre className="max-h-64 overflow-auto bg-muted/60 p-2 rounded text-[11px] font-mono whitespace-pre-wrap">
                  {pendingFix?.fixSQL ?? ""}
                </pre>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isApplying} data-testid="button-cancel-fix">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isApplying || !pendingFix}
              onClick={(e) => {
                e.preventDefault();
                if (pendingFix) applyFixMutation.mutate(pendingFix.table);
              }}
              data-testid="button-confirm-fix"
            >
              {isApplying ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                  Applying…
                </>
              ) : (
                <>
                  <Wrench className="w-4 h-4 mr-1" />
                  Apply fix
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
