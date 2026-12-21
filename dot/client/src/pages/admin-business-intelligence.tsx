import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Database,
  Boxes,
  Plug,
  Bot,
  Layers,
  LayoutDashboard,
  CheckCircle2,
  XCircle,
  Loader2,
  Server,
  Radio,
  Sparkles,
  ShieldCheck,
  Wand2,
  ArrowRight,
  BookOpen,
  ExternalLink,
  FileBarChart,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { AdminBackLink } from "@/components/AdminBackLink";
import { BIAssistantChat } from "@/components/BIAssistantChat";
import type { GitInstruction } from "@shared/schema";
import { BrandIqContent } from "@/components/BrandIqContent";
import { DemoReportButton } from "@/components/DemoReportButton";

// Task #567 — persisted monthly Subscribers & Revenues report snapshots.
interface SubscriberMonthlyReport {
  month: string;
  brandId: string | null;
  demo: boolean;
  metrics: {
    grossAdds: number;
    cancellations: number;
    portOuts: number;
    churn: number;
    netAdds: number;
    endingActive: number;
    churnRatePct: number;
    mrr: number;
    arpu: number;
  };
  generatedAt: string;
}

function SubscriberRevenueReportsCard() {
  const { data, isLoading } = useQuery<{ reports: SubscriberMonthlyReport[] }>({
    queryKey: ["/api/admin/subscriber-analytics/reports"],
  });
  const reports = data?.reports ?? [];
  const anyDemo = reports.some((r) => r.demo);

  return (
    <Card data-testid="card-subrev-monthly-reports">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            <FileBarChart className="h-5 w-5" />
            Subscribers &amp; Revenues — Monthly Reports
            {anyDemo && (
              <span
                className="rounded-full border border-dashed border-muted-foreground/40 px-2 py-0.5 text-[10px] font-normal text-muted-foreground"
                title="Sample data shown until real subscriptions exist"
                data-testid="badge-subrev-reports-demo"
              >
                Demo data
              </span>
            )}
          </CardTitle>
          <CardDescription>
            Persisted month-end snapshots: gross adds, churn (cancellations + port-outs), net adds, ending active base, MRR, and ARPU.
          </CardDescription>
        </div>
        <DemoReportButton reportKey="bi-subscriber-revenue-monthly" />
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading reports…
          </div>
        ) : reports.length === 0 ? (
          <p className="text-sm text-muted-foreground">No monthly reports yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Month</th>
                  <th className="py-2 pr-3 font-medium">Brand</th>
                  <th className="py-2 pr-3 font-medium text-right">Gross adds</th>
                  <th className="py-2 pr-3 font-medium text-right">Churn</th>
                  <th className="py-2 pr-3 font-medium text-right">Net adds</th>
                  <th className="py-2 pr-3 font-medium text-right">Active (EOM)</th>
                  <th className="py-2 pr-3 font-medium text-right">Churn rate</th>
                  <th className="py-2 pr-3 font-medium text-right">MRR</th>
                  <th className="py-2 font-medium text-right">ARPU</th>
                </tr>
              </thead>
              <tbody>
                {reports.map((r) => (
                  <tr key={`${r.month}-${r.brandId ?? "all"}`} className="border-b last:border-0" data-testid={`row-subrev-report-${r.month}-${r.brandId ?? "all"}`}>
                    <td className="py-2 pr-3 whitespace-nowrap">{r.month}</td>
                    <td className="py-2 pr-3">{r.brandId ?? "All brands"}</td>
                    <td className="py-2 pr-3 text-right">{r.metrics.grossAdds.toLocaleString()}</td>
                    <td className="py-2 pr-3 text-right">
                      {r.metrics.churn.toLocaleString()}
                      <span className="text-xs text-muted-foreground"> ({r.metrics.cancellations}+{r.metrics.portOuts}p)</span>
                    </td>
                    <td className={`py-2 pr-3 text-right ${r.metrics.netAdds < 0 ? "text-red-600" : ""}`}>
                      {r.metrics.netAdds > 0 ? "+" : ""}{r.metrics.netAdds.toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 text-right">{r.metrics.endingActive.toLocaleString()}</td>
                    <td className="py-2 pr-3 text-right">{r.metrics.churnRatePct}%</td>
                    <td className="py-2 pr-3 text-right">${r.metrics.mrr.toLocaleString()}</td>
                    <td className="py-2 text-right">${r.metrics.arpu.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface DataModelDomain {
  key: string;
  name: string;
  description: string;
  entities: string[];
  entityCounts?: Record<string, number>;
  rowCount?: number;
}

interface IntegrationCard {
  id: string;
  name: string;
  category: string;
  purpose: string;
  usedIn: string;
  authMethod: string;
  status: "configured" | "not_configured";
  statusLabel: string;
  details: Array<{ label: string; value: string }>;
}

interface AiAgentSummary {
  id: string;
  name: string;
  provider: string;
  modelId: string;
  mcpEndpoint: string | null;
  mcpConnectionStatus: string;
  isActive: boolean;
  route?: string | null;
}

interface SemanticLayer {
  title: string;
  description: string;
  points: string[];
  builtIn?: boolean;
  id?: string;
  kind?: string;
}

interface DashboardMapEntry {
  name: string;
  description: string;
  poweredBy: string[];
  builtIn?: boolean;
  id?: string;
  kind?: string;
  route?: string | null;
}

interface BusinessIntelligenceOverview {
  dataModels: {
    domains: DataModelDomain[];
    domainCount: number;
    entityCount: number;
    totalRowCount?: number;
    countsAreApproximate?: boolean;
  };
  integrations: IntegrationCard[];
  aiAgents: AiAgentSummary[];
  semanticLayers: SemanticLayer[];
  dashboardMap: DashboardMapEntry[];
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`;
  return n.toLocaleString();
}

function StatusBadge({ status, label }: { status: string; label: string }) {
  const configured = status === "configured";
  return (
    <Badge
      variant="outline"
      className={
        configured
          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          : "border-muted-foreground/30 bg-muted text-muted-foreground"
      }
      data-testid={`badge-status-${status}`}
    >
      {configured ? (
        <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
      ) : (
        <XCircle className="h-3.5 w-3.5 mr-1" />
      )}
      {label}
    </Badge>
  );
}

export default function AdminBusinessIntelligence() {
  const { data, isLoading, isError } = useQuery<BusinessIntelligenceOverview>({
    queryKey: ["/api/admin/business-intelligence"],
  });

  const { data: instructions, isLoading: instructionsLoading } = useQuery<GitInstruction[]>({
    queryKey: ["/api/git-instructions"],
  });

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6">
          <AdminBackLink testId="button-back-to-admin-bi" />
        </div>

        <div className="mb-8 flex items-start gap-4">
          <div className="rounded-xl bg-sky-500/10 p-3 text-sky-600 dark:text-sky-400">
            <Database className="h-7 w-7" />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight" data-testid="text-page-title">
              Business Intelligence
            </h1>
            <p className="mt-1 max-w-3xl text-muted-foreground">
              A read-only map of the platform's data and intelligence backbone:
              data models, integrations, AI agents, semantic layers, and the
              dashboards they power. No secret values are ever shown here.
            </p>
          </div>
        </div>

        {isLoading && (
          <div className="flex items-center justify-center py-24 text-muted-foreground">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" />
            Loading business intelligence overview…
          </div>
        )}

        {isError && (
          <Card className="border-destructive/40">
            <CardContent className="py-8 text-center text-destructive">
              Failed to load the business intelligence overview. Please try again.
            </CardContent>
          </Card>
        )}

        {data && <BIAssistantChat />}

        {data && (
          <Tabs defaultValue="data-models" className="w-full">
            <TabsList className="mb-6 flex h-auto flex-wrap justify-start gap-1">
              <TabsTrigger value="data-models" data-testid="tab-data-models">
                <Boxes className="mr-1.5 h-4 w-4" /> Data Models
              </TabsTrigger>
              <TabsTrigger value="integrations" data-testid="tab-integrations">
                <Plug className="mr-1.5 h-4 w-4" /> Integrations
              </TabsTrigger>
              <TabsTrigger value="ai-agents" data-testid="tab-ai-agents">
                <Bot className="mr-1.5 h-4 w-4" /> AI Agents
              </TabsTrigger>
              <TabsTrigger value="semantic" data-testid="tab-semantic">
                <Layers className="mr-1.5 h-4 w-4" /> Semantic Layers
              </TabsTrigger>
              <TabsTrigger value="dashboards" data-testid="tab-dashboards">
                <LayoutDashboard className="mr-1.5 h-4 w-4" /> Dashboards
              </TabsTrigger>
              <TabsTrigger value="instructions" data-testid="tab-instructions">
                <BookOpen className="mr-1.5 h-4 w-4" /> Instructions
              </TabsTrigger>
              <TabsTrigger value="reports" data-testid="tab-reports">
                <FileBarChart className="mr-1.5 h-4 w-4" /> Reports
              </TabsTrigger>
            </TabsList>

            {/* Data Models */}
            <TabsContent value="data-models" className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <Badge variant="secondary" className="text-sm" data-testid="badge-entity-count">
                  {data.dataModels.entityCount} data entities
                </Badge>
                <Badge variant="outline" className="text-sm" data-testid="badge-domain-count">
                  {data.dataModels.domainCount} domains
                </Badge>
                {typeof data.dataModels.totalRowCount === "number" && (
                  <Badge variant="outline" className="text-sm" data-testid="badge-total-rows">
                    ~{formatCount(data.dataModels.totalRowCount)} rows
                  </Badge>
                )}
              </div>
              {data.dataModels.countsAreApproximate && (
                <p className="text-xs text-muted-foreground">
                  Row counts are approximate estimates from PostgreSQL planner
                  statistics and only reflect aggregate totals.
                </p>
              )}
              <Accordion type="multiple" className="space-y-3">
                {data.dataModels.domains.map((domain) => (
                  <AccordionItem
                    key={domain.key}
                    value={domain.key}
                    className="rounded-lg border bg-card px-4"
                    data-testid={`domain-${domain.key}`}
                  >
                    <AccordionTrigger className="hover:no-underline">
                      <div className="flex flex-1 items-center justify-between gap-3 pr-3 text-left">
                        <span className="font-semibold">{domain.name}</span>
                        <div className="flex shrink-0 items-center gap-2">
                          {typeof domain.rowCount === "number" && (
                            <Badge
                              variant="secondary"
                              className="shrink-0 font-normal"
                              data-testid={`domain-rowcount-${domain.key}`}
                            >
                              ~{formatCount(domain.rowCount)} rows
                            </Badge>
                          )}
                          <Badge variant="outline" className="shrink-0">
                            {domain.entities.length}
                          </Badge>
                        </div>
                      </div>
                    </AccordionTrigger>
                    <AccordionContent>
                      <p className="mb-3 text-sm text-muted-foreground">
                        {domain.description}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {domain.entities.map((entity) => {
                          const count = domain.entityCounts?.[entity];
                          return (
                            <code
                              key={entity}
                              className="inline-flex items-center gap-1.5 rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground"
                              data-testid={`entity-${entity}`}
                            >
                              {entity}
                              {typeof count === "number" && (
                                <span className="rounded-sm bg-background px-1 text-[10px] font-semibold text-muted-foreground">
                                  {formatCount(count)}
                                </span>
                              )}
                            </code>
                          );
                        })}
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
            </TabsContent>

            {/* Integrations */}
            <TabsContent value="integrations" className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                {data.integrations.map((integration) => (
                  <Card key={integration.id} data-testid={`integration-${integration.id}`}>
                    <CardHeader>
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Server className="h-5 w-5 text-muted-foreground" />
                          <CardTitle className="text-lg">{integration.name}</CardTitle>
                        </div>
                        <StatusBadge status={integration.status} label={integration.statusLabel} />
                      </div>
                      <Badge variant="outline" className="mt-1 w-fit text-xs">
                        {integration.category}
                      </Badge>
                      <CardDescription className="pt-2">
                        {integration.purpose}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3 text-sm">
                      <div>
                        <span className="font-medium text-muted-foreground">Used in: </span>
                        {integration.usedIn}
                      </div>
                      <div>
                        <span className="font-medium text-muted-foreground">Auth: </span>
                        {integration.authMethod}
                      </div>
                      {integration.details.length > 0 && (
                        <dl className="space-y-1.5 border-t pt-3">
                          {integration.details.map((d) => (
                            <div key={d.label} className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
                              <dt className="shrink-0 font-medium text-muted-foreground sm:w-32">
                                {d.label}
                              </dt>
                              <dd className="font-mono text-xs">{d.value}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            </TabsContent>

            {/* AI Agents */}
            <TabsContent value="ai-agents" className="space-y-4">
              {data.aiAgents.length === 0 ? (
                <Card>
                  <CardContent className="py-12 text-center text-muted-foreground">
                    <Bot className="mx-auto mb-3 h-8 w-8 opacity-50" />
                    No AI agents are configured yet. Configure agents in{" "}
                    <span className="font-medium">AI &amp; Secrets Configuration</span>.
                  </CardContent>
                </Card>
              ) : (
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {data.aiAgents.map((agent) => {
                    const AgentCard = (
                      <Card
                        key={agent.id}
                        data-testid={`ai-agent-${agent.id}`}
                        className={
                          agent.route
                            ? "cursor-pointer transition-all hover:border-purple-300 hover:shadow-sm dark:hover:border-purple-700"
                            : undefined
                        }
                      >
                        <CardHeader>
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Sparkles className="h-5 w-5 text-purple-500" />
                              <CardTitle className="text-base">{agent.name}</CardTitle>
                            </div>
                            <Badge
                              variant="outline"
                              className={
                                agent.isActive
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                  : "border-muted-foreground/30 bg-muted text-muted-foreground"
                              }
                            >
                              {agent.isActive ? "Active" : "Inactive"}
                            </Badge>
                          </div>
                        </CardHeader>
                        <CardContent className="space-y-2 text-sm">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-muted-foreground">Provider:</span>
                            <span className="capitalize">{agent.provider}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-muted-foreground">Model:</span>
                            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                              {agent.modelId}
                            </code>
                          </div>
                          {agent.mcpEndpoint && (
                            <div className="flex items-center gap-2">
                              <Radio className="h-3.5 w-3.5 text-muted-foreground" />
                              <code className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                                {agent.mcpEndpoint}
                              </code>
                            </div>
                          )}
                          <div className="flex items-center gap-2 pt-1">
                            <span className="font-medium text-muted-foreground">MCP:</span>
                            <Badge variant="secondary" className="text-xs capitalize">
                              {agent.mcpConnectionStatus}
                            </Badge>
                          </div>
                          {agent.route && (
                            <div className="flex items-center gap-1 pt-2 text-xs font-medium text-purple-600 dark:text-purple-400">
                              Open agent page <ArrowRight className="h-3.5 w-3.5" />
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    );
                    return agent.route ? (
                      <Link key={agent.id} href={agent.route}>
                        {AgentCard}
                      </Link>
                    ) : (
                      AgentCard
                    );
                  })}
                </div>
              )}
            </TabsContent>

            {/* Semantic Layers */}
            <TabsContent value="semantic" className="space-y-4">
              {data.semanticLayers.map((layer) => (
                <Card
                  key={layer.id || layer.title}
                  data-testid={`semantic-${layer.title}`}
                  className={layer.builtIn === false ? "border-sky-300 dark:border-sky-700/60" : undefined}
                >
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="h-5 w-5 text-teal-600" />
                        <CardTitle className="text-lg">{layer.title}</CardTitle>
                      </div>
                      {layer.builtIn === false && (
                        <Badge
                          variant="outline"
                          className="shrink-0 border-sky-400/50 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                          data-testid={`badge-custom-semantic-${layer.title}`}
                        >
                          <Wand2 className="mr-1 h-3 w-3" /> Custom
                        </Badge>
                      )}
                    </div>
                    <CardDescription className="pt-1">{layer.description}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ul className="space-y-2">
                      {layer.points.map((point, i) => (
                        <li key={i} className="flex gap-2 text-sm text-muted-foreground">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-teal-500" />
                          {point}
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              ))}
            </TabsContent>

            {/* Dashboards */}
            <TabsContent value="dashboards" className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                {data.dashboardMap.map((entry) => (
                  <Card
                    key={entry.id || entry.name}
                    data-testid={`dashboard-${entry.name}`}
                    className={entry.builtIn === false ? "border-sky-300 dark:border-sky-700/60" : undefined}
                  >
                    <CardHeader>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <LayoutDashboard className="h-5 w-5 text-sky-600" />
                          <CardTitle className="text-lg">{entry.name}</CardTitle>
                        </div>
                        {entry.builtIn === false && (
                          <Badge
                            variant="outline"
                            className="shrink-0 border-sky-400/50 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                            data-testid={`badge-custom-dashboard-${entry.name}`}
                          >
                            <Wand2 className="mr-1 h-3 w-3" /> Custom
                          </Badge>
                        )}
                      </div>
                      <CardDescription className="pt-1">{entry.description}</CardDescription>
                      {entry.route && (
                        <a
                          href={entry.route}
                          className="pt-1 text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
                          data-testid={`link-dashboard-route-${entry.name}`}
                        >
                          {entry.route}
                        </a>
                      )}
                    </CardHeader>
                    <CardContent>
                      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Powered by
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {entry.poweredBy.map((source) => (
                          <Badge key={source} variant="secondary" className="text-xs">
                            {source}
                          </Badge>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </TabsContent>

            {/* Instructions */}
            <TabsContent value="instructions" className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Git-hosted instruction repositories (skills) that serve as
                business-level guidance for the platform's AI agents — covering
                problem solving, design approach, security, documentation, and
                more. This view is read-only; instructions are managed on the
                Ethos &amp; Instructions page.
              </p>
              {instructionsLoading ? (
                <div className="flex items-center justify-center py-12 text-muted-foreground">
                  <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                  Loading instructions…
                </div>
              ) : !instructions || instructions.length === 0 ? (
                <Card className="border-dashed">
                  <CardContent className="py-12 text-center text-muted-foreground">
                    <BookOpen className="mx-auto mb-3 h-8 w-8 opacity-50" />
                    No instruction skills configured yet.
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-4">
                  {instructions.map((instruction) => {
                    const extraLinks = Array.from(
                      new Set(
                        (instruction.description?.match(/https?:\/\/[^\s)]+/g) ?? [])
                          .map((u) => u.replace(/[.,;)]+$/, ""))
                          .filter((u) => u !== instruction.url),
                      ),
                    );
                    return (
                      <Card
                        key={instruction.id}
                        className="border-l-4 border-l-indigo-500"
                        data-testid={`bi-instruction-${instruction.id}`}
                      >
                        <CardContent className="flex items-start gap-3 py-5">
                          <div className="shrink-0 rounded-lg bg-indigo-50 p-2.5 dark:bg-indigo-900/20">
                            <BookOpen className="h-5 w-5 text-indigo-600" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-base font-semibold">{instruction.name}</h3>
                              {instruction.kind && (
                                <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                                  {instruction.kind}
                                </span>
                              )}
                              {typeof instruction.version === "number" && (
                                <span
                                  className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                                  data-testid={`bi-instruction-version-${instruction.id}`}
                                >
                                  v{instruction.version}
                                </span>
                              )}
                            </div>
                            {instruction.url && (
                              <a
                                href={instruction.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-0.5 flex items-center gap-1 break-all text-sm text-indigo-600 hover:underline dark:text-indigo-400"
                                data-testid={`bi-instruction-url-${instruction.id}`}
                              >
                                {instruction.url}
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            )}
                            {extraLinks.map((url) => (
                              <a
                                key={url}
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-0.5 flex items-center gap-1 break-all text-xs text-emerald-600 hover:underline dark:text-emerald-400"
                                data-testid={`bi-instruction-preview-url-${instruction.id}`}
                              >
                                {url}
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            ))}
                            {instruction.description && (
                              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                                {instruction.description}
                              </p>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </TabsContent>

            {/* Reports (Subscribers & Revenues monthly + BrandIQ) */}
            <TabsContent value="reports" className="space-y-4">
              <SubscriberRevenueReportsCard />
              <BrandIqContent />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}
