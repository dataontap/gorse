import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ArrowDownToLine, BarChart3, CalendarDays, CheckCircle2, Database, FileText, Loader2 } from "lucide-react";
import { brandIqReportCatalogue, brandIqReportRegistry, type ReportPeriod, type BrandIqReportDefinition } from "@shared/report-registry";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MetricInfo } from "@/components/metric-info";

export interface ReportSummary {
  key: string;
  label?: string;
  value: string | number | null;
  previous?: string | number | null;
  delta?: string | number | null;
  unit?: string;
}

interface ReportBreakdown {
  key?: string;
  label?: string;
  category?: string;
  current: number | null;
  previous?: number | null;
  absoluteChange?: number | null;
  percentChange?: number | null;
  amountsByCurrency?: Record<string, string>;
  previousAmountsByCurrency?: Record<string, string>;
  currencyComparisons?: Record<string, CurrencyComparison>;
  averageMetric?: number | null;
  previousAverageMetric?: number | null;
}

interface ReportColumn {
  key: string;
  label: string;
}

export interface CurrencyComparison {
  currentMinor: string | null;
  previousMinor: string | null;
  absoluteChangeMinor: string | null;
  percentChange: number | null;
}

export interface ReportResult {
  reportKey?: string;
  summary?: ReportSummary[] | {
    count?: { current: number | null; previous: number | null; absoluteChange?: number | null };
    amountsByCurrency?: Record<string, string>;
    previousAmountsByCurrency?: Record<string, string>;
    currencyComparisons?: Record<string, CurrencyComparison>;
    averageMetric?: number | null;
    previousAverageMetric?: number | null;
    nps?: number | null;
    previousNps?: number | null;
  };
  totals?: ReportSummary[];
  breakdown?: ReportBreakdown[];
  columns?: ReportColumn[];
  rows?: Array<Record<string, string | number | null>>;
  coverage?: { status?: "available" | "complete" | "partial" | "unavailable"; message?: string };
  provenance?: string[] | { kind?: "live" | "demo" | "mixed"; source?: string; freshness?: string; generatedAt?: string };
  demo?: boolean;
}

const formatValue = (value: string | number | null | undefined, unit?: string) => {
  if (value == null) return "Unavailable";
  const formatted = typeof value === "number" ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : value;
  return unit === "currency" ? formatted : `${formatted}${unit ?? ""}`;
};

const formatAmounts = (amounts: Record<string, string> | undefined) => {
  const entries = Object.entries(amounts ?? {});
  return entries.length
    ? entries.map(([currency, minor]) => `${currency} ${(Number(minor) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(", ")
    : "Unavailable";
};

const formatComparedAmounts = (
  comparisons: Record<string, CurrencyComparison> | undefined,
  side: "currentMinor" | "previousMinor",
) => {
  const entries = Object.entries(comparisons ?? {});
  return entries.length
    ? entries.map(([currency, value]) => value[side] == null
      ? `${currency} Unavailable`
      : `${currency} ${(Number(value[side]) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(", ")
    : "Unavailable";
};

export function buildReportSummaries(
  data: ReportResult | undefined,
  report: BrandIqReportDefinition,
): ReportSummary[] {
  if (!data?.summary) return data?.totals ?? [];
  if (Array.isArray(data.summary)) return data.summary;
  const result: ReportSummary[] = [];
  if (data.summary.count) result.push({ key: "count", label: report.fields.find((field) => field.key === "count")?.label ?? "Events", value: data.summary.count.current, previous: data.summary.count.previous, delta: data.summary.count.absoluteChange });
  const currencyCodes = new Set([
    ...Object.keys(data.summary.amountsByCurrency ?? {}),
    ...Object.keys(data.summary.previousAmountsByCurrency ?? {}),
    ...Object.keys(data.summary.currencyComparisons ?? {}),
  ]);
  for (const currency of [...currencyCodes].sort()) {
    const comparison = data.summary.currencyComparisons?.[currency];
    const currentMinor = comparison?.currentMinor ?? data.summary.amountsByCurrency?.[currency] ?? null;
    const previousMinor = comparison?.previousMinor ?? data.summary.previousAmountsByCurrency?.[currency] ?? null;
    const changeMinor = comparison?.absoluteChangeMinor ?? null;
    result.push({
      key: "amountsByCurrency",
      label: `Value (${currency})`,
      value: currentMinor == null ? null : Number(currentMinor) / 100,
      previous: previousMinor == null ? null : Number(previousMinor) / 100,
      delta: changeMinor == null ? null : Number(changeMinor) / 100,
    });
  }
  if (data.summary.averageMetric != null) result.push({ key: "averageScore", label: "Average score", value: data.summary.averageMetric, previous: data.summary.previousAverageMetric });
  if (data.summary.nps != null) result.push({ key: "nps", label: "NPS", value: data.summary.nps, previous: data.summary.previousNps });
  return result;
}

function defaultSelection(granularity: ReportPeriod): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return granularity === "day" ? `${year}-${month}-${day}` : granularity === "month" ? `${year}-${month}` : String(year);
}

function MetricHelp({ report, metricKey, isDemo }: { report: BrandIqReportDefinition; metricKey: string; isDemo: boolean }) {
  const metric = report.fields.find((item) => item.key === metricKey);
  return metric ? <MetricInfo metricId={`brandiq-report-${report.key}-${metric.key}`} isDemo={isDemo} /> : null;
}

function ReportViewer({ report, brandId }: { report: BrandIqReportDefinition; brandId: string }) {
  const [granularity, setGranularity] = useState<ReportPeriod>("month");
  const [selection, setSelection] = useState(defaultSelection("month"));
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const zones = useMemo(() => {
    try {
      return (Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] }).supportedValuesOf?.("timeZone") ?? ["UTC"];
    } catch {
      return ["UTC"];
    }
  }, []);
  const params = new URLSearchParams({ period: granularity, selection, timezone });
  if (brandId !== "all") params.set("brandId", brandId);
  const query = useQuery<ReportResult>({
    queryKey: ["/api/admin/brandiq/reports", report.key, granularity, selection, timezone, brandId],
    queryFn: async () => {
      const response = await fetch(`/api/admin/brandiq/reports/${encodeURIComponent(report.key)}?${params}`, { credentials: "include" });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(detail || `Report request failed (${response.status})`);
      }
      const json = await response.json();
      return json.data ?? json;
    },
  });
  const data = query.data;
  const summaries = useMemo(() => buildReportSummaries(data, report), [data, report]);
  const provenanceList = Array.isArray(data?.provenance) ? data.provenance : [];
  const provenanceObject = data?.provenance && !Array.isArray(data.provenance) ? data.provenance : undefined;
  const isDemo = data?.demo || provenanceList.some((item) => item.toLowerCase().includes("demo")) || provenanceObject?.kind === "demo" || provenanceObject?.kind === "mixed";
  const coverageStatus = data?.coverage?.status;

  const changeGranularity = (value: ReportPeriod) => {
    setGranularity(value);
    setSelection(defaultSelection(value));
  };

  return (
    <Card className="border-fuchsia-200" data-testid="brandiq-report-viewer">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex flex-wrap items-center gap-2">
              {report.title}
              {isDemo && <Badge variant="outline" className="border-amber-500 text-amber-700">Demo data</Badge>}
            </CardTitle>
            <CardDescription className="mt-1">{report.purpose}</CardDescription>
          </div>
          <Badge variant="secondary">{report.theme}</Badge>
        </div>
        <div className="grid gap-3 pt-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className="space-y-1 text-sm font-medium">
            Calendar period
            <Select value={granularity} onValueChange={(value) => changeGranularity(value as ReportPeriod)}>
              <SelectTrigger aria-label="Calendar period"><SelectValue /></SelectTrigger>
              <SelectContent>{report.supportedPeriods.map((period) => <SelectItem key={period} value={period}>{period[0].toUpperCase() + period.slice(1)}</SelectItem>)}</SelectContent>
            </Select>
          </label>
          <label className="space-y-1 text-sm font-medium">
            Selected {granularity}
            <input
              type={granularity === "year" ? "number" : granularity}
              min={granularity === "year" ? 2000 : undefined}
              max={granularity === "year" ? 2100 : undefined}
              value={selection}
              onChange={(event) => setSelection(event.target.value)}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </label>
          <label className="space-y-1 text-sm font-medium xl:col-span-2">
            IANA timezone
            <Select value={timezone} onValueChange={setTimezone}>
              <SelectTrigger aria-label="IANA timezone"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">{zones.map((zone) => <SelectItem key={zone} value={zone}>{zone}</SelectItem>)}</SelectContent>
            </Select>
          </label>
        </div>
        <p className="flex items-start gap-2 text-xs text-muted-foreground"><CalendarDays className="h-3.5 w-3.5 shrink-0" />{report.comparison}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isLoading ? (
          <div className="flex items-center justify-center gap-2 rounded-lg border p-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading report…</div>
        ) : query.isError ? (
          <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertTitle>Report unavailable</AlertTitle><AlertDescription>{query.error instanceof Error ? query.error.message : "The report could not be loaded."} <Button variant="outline" size="sm" className="mt-2 block" onClick={() => query.refetch()}>Try again</Button></AlertDescription></Alert>
        ) : (
          <>
            {(coverageStatus === "partial" || coverageStatus === "unavailable") && (
              <Alert><AlertCircle className="h-4 w-4" /><AlertTitle>{coverageStatus === "partial" ? "Partial historical coverage" : "Coverage unavailable"}</AlertTitle><AlertDescription>{data?.coverage?.message || "The source does not have defensible event history for this period; absent history is not shown as zero."}</AlertDescription></Alert>
            )}
            {summaries.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {summaries.map((metric) => (
                  <div key={metric.key} className="rounded-lg border p-4">
                    <div className="flex items-center gap-1 text-xs font-medium text-muted-foreground">{metric.label ?? metric.key}<MetricHelp report={report} metricKey={metric.key} isDemo={!!isDemo} /></div>
                    <div className="mt-1 text-2xl font-semibold">{formatValue(metric.value, metric.unit)}</div>
                    <div className="mt-1 text-xs text-muted-foreground">Previous: {formatValue(metric.previous, metric.unit)}{metric.delta != null && <> · Change: {formatValue(metric.delta, metric.unit)}</>}</div>
                  </div>
                ))}
              </div>
            )}
            {!!data?.breakdown?.length && (
              <div className="rounded-lg border p-4">
                <h4 className="mb-3 flex items-center gap-2 text-sm font-medium"><BarChart3 className="h-4 w-4" />Current vs previous breakdown<MetricHelp report={report} metricKey={report.categoryDimension} isDemo={!!isDemo} /></h4>
                <div className="space-y-3">{data.breakdown.map((item) => {
                  const current = item.current ?? 0;
                  const max = Math.max(current, item.previous ?? 0, 1);
                  return <div key={item.key ?? item.category ?? item.label}>
                    <div className="mb-1 flex justify-between gap-3 text-sm"><span>{item.label ?? item.category}</span><span className="tabular-nums">{item.current?.toLocaleString() ?? "unavailable"} <span className="text-muted-foreground">/ {item.previous?.toLocaleString() ?? "unavailable"}</span></span></div>
                    {item.currencyComparisons && Object.keys(item.currencyComparisons).length > 0
                      ? <div className="mb-1 text-xs text-muted-foreground">Value: {formatComparedAmounts(item.currencyComparisons, "currentMinor")} · Previous: {formatComparedAmounts(item.currencyComparisons, "previousMinor")}</div>
                      : (Object.keys(item.amountsByCurrency ?? {}).length > 0 || Object.keys(item.previousAmountsByCurrency ?? {}).length > 0) && <div className="mb-1 text-xs text-muted-foreground">Value: {formatAmounts(item.amountsByCurrency)} · Previous: {formatAmounts(item.previousAmountsByCurrency)}</div>}
                    {(item.averageMetric != null || item.previousAverageMetric != null) && <div className="mb-1 text-xs text-muted-foreground">Average: {formatValue(item.averageMetric)} · Previous: {formatValue(item.previousAverageMetric)}</div>}
                    <div className="h-2 rounded bg-muted"><div className="h-2 rounded bg-fuchsia-600" style={{ width: `${(current / max) * 100}%` }} /></div>
                  </div>;
                })}</div>
              </div>
            )}
            {!!data?.rows?.length && (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full min-w-[560px] text-sm">
                  <thead className="bg-muted/50"><tr>{(data.columns ?? Object.keys(data.rows[0]).map((key) => ({ key, label: key }))).map((column) => <th key={column.key} scope="col" className="px-3 py-2 text-left font-medium">{column.label}</th>)}</tr></thead>
                  <tbody>{data.rows.map((row, index) => <tr key={index} className="border-t">{(data.columns ?? Object.keys(row).map((key) => ({ key, label: key }))).map((column) => <td key={column.key} className="px-3 py-2">{formatValue(row[column.key])}</td>)}</tr>)}</tbody>
                </table>
              </div>
            )}
            {!data?.rows?.length && !!data?.breakdown?.length && (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full min-w-[560px] text-sm">
                  <thead className="bg-muted/50"><tr><th scope="col" className="px-3 py-2 text-left"><span className="inline-flex items-center gap-1">Category<MetricHelp report={report} metricKey={report.categoryDimension} isDemo={!!isDemo} /></span></th><th scope="col" className="px-3 py-2 text-right">Current</th><th scope="col" className="px-3 py-2 text-right">Previous</th><th scope="col" className="px-3 py-2 text-right">Change</th></tr></thead>
                  <tbody>{data.breakdown.map((row) => <tr key={row.key ?? row.category ?? row.label} className="border-t"><td className="px-3 py-2">{row.label ?? row.category}</td><td className="px-3 py-2 text-right">{formatValue(row.current)}</td><td className="px-3 py-2 text-right">{formatValue(row.previous)}</td><td className="px-3 py-2 text-right">{formatValue(row.absoluteChange)}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {!summaries.length && !data?.breakdown?.length && !data?.rows?.length && coverageStatus !== "unavailable" && (
              <div className="rounded-lg border border-dashed p-8 text-center"><CheckCircle2 className="mx-auto mb-2 h-5 w-5 text-muted-foreground" /><p className="text-sm font-medium">No qualifying activity</p><p className="mt-1 text-xs text-muted-foreground">The source has coverage, but no events matched this authorized scope and calendar period.</p></div>
            )}
            <div className="flex flex-wrap gap-x-5 gap-y-2 rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
              <span className="flex items-center gap-1"><Database className="h-3.5 w-3.5" />{provenanceObject?.source ?? (provenanceList.length ? provenanceList.join(", ") : report.sources.join(", "))}</span>
              <span>{provenanceObject?.freshness ?? report.freshness}</span>
              {provenanceObject?.generatedAt && <span>Generated {new Date(provenanceObject.generatedAt).toLocaleString()}</span>}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function BrandIqReportSuite() {
  const [selectedKey, setSelectedKey] = useState(brandIqReportRegistry[0].key);
  const [brandId, setBrandId] = useState("all");
  const brands = useQuery<Array<{ id: string; name: string }>>({ queryKey: ["/api/admin/brands"] });
  const selected = brandIqReportRegistry.find((report) => report.key === selectedKey) ?? brandIqReportRegistry[0];
  const themes = [...new Set(brandIqReportCatalogue.map((report) => report.theme))];

  return (
    <section className="space-y-4" aria-labelledby="brandiq-report-suite-title">
      <Card className="bg-gradient-to-br from-fuchsia-50/80 to-background dark:from-fuchsia-950/20">
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div><CardTitle id="brandiq-report-suite-title" className="flex items-center gap-2"><FileText className="h-5 w-5 text-fuchsia-600" />Lifecycle & revenue reports</CardTitle><CardDescription>Calendar-accurate, privacy-safe operational reporting for your authorized brands.</CardDescription></div>
          <Button asChild variant="outline"><a href="/api/admin/brandiq/reports/catalogue.pdf" download><ArrowDownToLine className="mr-2 h-4 w-4" />Download PDF catalogue</a></Button>
        </CardHeader>
        <CardContent>
          <label className="block max-w-sm space-y-1 text-sm font-medium">Authorized brand
            <Select value={brandId} onValueChange={setBrandId}><SelectTrigger aria-label="Authorized brand"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All authorized brands</SelectItem>{(brands.data ?? []).map((brand) => <SelectItem key={brand.id} value={brand.id}>{brand.name}</SelectItem>)}</SelectContent></Select>
          </label>
        </CardContent>
      </Card>
      <div className="space-y-5">
         {themes.map((theme) => <div key={theme}><h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{theme}</h3><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{brandIqReportCatalogue.filter((report) => report.theme === theme).map((report, index) => report.presentation === "calendar" ? <button key={`${report.key}-${index}`} type="button" onClick={() => setSelectedKey(report.key)} aria-pressed={selectedKey === report.key} className={`rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selectedKey === report.key ? "border-fuchsia-500 bg-fuchsia-50 dark:bg-fuchsia-950/20" : "hover:bg-muted/50"}`}><span className="font-medium">{report.title}</span><span className="mt-1 block text-xs text-muted-foreground">{report.purpose}</span><Badge variant="outline" className="mt-3">Live · coverage aware</Badge></button> : <div key={`${report.key}-${index}`} className="rounded-lg border p-4 text-left"><span className="font-medium">{report.title}</span><span className="mt-1 block text-xs text-muted-foreground">{report.purpose}</span><Badge variant="outline" className="mt-3">{report.availability}</Badge></div>)}</div></div>)}
      </div>
      <ReportViewer report={selected} brandId={brandId} />
    </section>
  );
}