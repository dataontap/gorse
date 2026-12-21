import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BarChart3, ArrowDown, ArrowDownToLine, ArrowUp, Brain, CalendarDays, CheckCircle2, ChevronRight, ClipboardList, CreditCard, FileSearch, Flame, Globe, LineChart, Loader2, Minus, MoonStar, RadioTower, Save, Smartphone, Sparkles, ShieldCheck, Signal, Target, TrendingUp, Users, Wifi, Globe2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { BusinessKpisSection, type BusinessKpiPeriod } from "@/components/BusinessKpisSection";
import { AdvancedNetworkInsightsSection } from "@/components/AdvancedNetworkInsightsSection";
import { ConsentLinkedInsightsSection, InfoPopover } from "@/components/ConsentLinkedInsightsSection";
import { advancedCannedReports } from "@/lib/consent-insights-definitions";
import { DemoReportButton } from "@/components/DemoReportButton";
import { BrandIqReportSuite } from "@/components/BrandIqReportSuite";

const insightCards = [
  {
    title: "What changed",
    description: "See the biggest shifts in subscriber behavior, usage, revenue, and support before you dig deeper.",
    icon: TrendingUp,
  },
  {
    title: "Why it matters",
    description: "Turn dashboard numbers into business signals for growth, churn, and product performance.",
    icon: Brain,
  },
  {
    title: "Where to look next",
    description: "Jump into a canned report or run a new query when the story needs more detail.",
    icon: FileSearch,
  },
];

const cannedReports = [
  {
    title: "Executive business snapshot",
    summary: "MRR, churn, ARPU, CSAT, and NPS with brand-level trends and change notes.",
    label: "Business KPI view",
    demoKey: "brandiq-executive-snapshot",
  },
  {
    title: "Subscriber behavior watchlist",
    summary: "Line growth, activation flow, plan changes, device mix, and usage spikes by segment.",
    label: "Usage + lifecycle",
    demoKey: "brandiq-subscriber-behavior",
  },
  {
    title: "Traffic and engagement intelligence",
    summary: "App category usage, roaming, hotspot, and network activity patterns across brands.",
    label: "Network + digital",
    demoKey: "brandiq-traffic-engagement",
  },
  {
    title: "Financial and operational health",
    summary: "Renewals, top-ups, provisioning, inventory, and service issues that affect revenue.",
    label: "Ops + finance",
    demoKey: "brandiq-financial-ops",
  },
];

const savedVariations = [
  {
    name: "Board summary",
    note: "Monthly executive snapshot with churn, revenue, and support changes.",
    cadence: "First day of every month",
  },
  {
    name: "Growth watchlist",
    note: "Compare the fastest-moving brands, segments, and activations.",
    cadence: "First day of every month",
  },
];

const suggestedQuestions = [
  "Which brands are seeing the fastest churn increase this week?",
  "What customer segments are driving the most data consumption?",
  "Where are activations failing most often in the last 24 hours?",
  "Which reports should I open for a board-ready summary?",
];

const intelligenceAreas = [
  "Telecom usage dashboards",
  "Traffic intelligence and app categories",
  "Customer behavior and engagement",
  "Multi-tenant brand reporting",
  "IoT and device health",
  "Lifecycle and event analytics",
  "API-ready reporting exports",
];

const geoHighlights = [
  "Weekend travel clusters outside home metro areas",
  "High-mobility users showing cross-city activity",
  "Night-time usage concentrated in urban cores",
  "Lifestyle patterns shifting by brand and plan",
];

type PeriodKey = "1h" | "6h" | "12h" | "24h" | "48h" | "7d" | "30d";


const lifestyleFlashcards = [
  { title: "Weekend away", stat: "31%", text: "Users outside their home area on Saturdays and Sundays.", icon: MoonStar },
  { title: "Late-night movement", stat: "22%", text: "Users active after 10pm show higher cross-region mobility.", icon: Flame },
  { title: "Active movers", stat: "14", text: "Average number of distinct cities visited in a 30-day window.", icon: Users },
  { title: "Lifestyle rhythm", stat: "6.8h", text: "Estimated sleep window from inactivity and usage gaps.", icon: MoonStar },
];

const demoBrandIqData = {
  device: {
    deviceTypes: [
      { label: "iOS", share: 56.2, change: 4.1 },
      { label: "Android", share: 41.3, change: -1.4 },
      { label: "Other", share: 2.5, change: -0.2 },
    ],
    networkCapability: [
      { label: "5G", share: 38.4, change: 8.7 },
      { label: "LTE", share: 49.8, change: -3.2 },
      { label: "3G/Other", share: 11.8, change: -5.5 },
    ],
    simMix: [
      { label: "eSIM", share: 61.9, change: 7.8 },
      { label: "Physical SIM", share: 38.1, change: -7.8 },
    ],
    topModels: [
      { model: "Pixel 10", subs: 1840, change: 12.4 },
      { model: "iPhone 16", subs: 1622, change: 8.9 },
      { model: "Galaxy S25", subs: 1311, change: -2.1 },
    ],
  },
  appUsage: {
    categories: [
      { category: "Streaming", current: 28.5, previous: 24.2 },
      { category: "Social", current: 21.3, previous: 20.1 },
      { category: "Maps", current: 12.7, previous: 10.8 },
    ],
    weekdayWeekend: [
      { category: "Streaming", weekday: 24.1, weekend: 33.8 },
      { category: "Social", weekday: 20.7, weekend: 22.4 },
    ],
    deviceTypeSplit: [
      { category: "Streaming", ios: 31.2, android: 68.8 },
      { category: "Social", ios: 47.5, android: 52.5 },
    ],
    labelInsights: [
      { title: "Top category", value: "Streaming", note: "Best opportunity for content bundles." },
      { title: "Fastest growth", value: "Maps", note: "Usage up among travelers and commuters." },
      { title: "Weekend lift", value: "+9.6pp", note: "Entertainment peaks on weekends." },
    ],
  },
  topApps: {
    bucketCount: 7,
    bucketLabel: "day" as const,
    apps: [
      { name: "YouTube", share: 18.4, change: 2.1, rank: 1, prevRank: 1, trend: [12, 13, 15, 17, 18, 18, 19], rankChange: "flat" as const },
      { name: "TikTok", share: 15.2, change: 3.4, rank: 2, prevRank: 3, trend: [10, 11, 12, 14, 15, 16, 17], rankChange: "up" as const },
      { name: "Google Maps", share: 11.3, change: 4.8, rank: 3, prevRank: 5, trend: [6, 7, 8, 10, 11, 11, 12], rankChange: "up" as const },
    ],
  },
  providers: [
    { provider: "Verizon", current: 1240, previous: 1180, change: 5.1 },
    { provider: "AT&T", current: 1012, previous: 1065, change: -5.0 },
    { provider: "T-Mobile", current: 968, previous: 901, change: 7.4 },
  ],
  location: {
    countries: [
      { country: "US", current: 2480, previous: 2310, change: 7.4 },
      { country: "CA", current: 214, previous: 172, change: 24.4 },
      { country: "MX", current: 168, previous: 151, change: 11.3 },
    ],
    cities: [
      { city: "New York", current: 612, previous: 590, change: 3.7 },
      { city: "Los Angeles", current: 488, previous: 442, change: 10.4 },
      { city: "Toronto", current: 177, previous: 131, change: 35.1 },
    ],
  },
};

type DemoBrandIqData = typeof demoBrandIqData;

export function BrandIqContent() {
  const [period, setPeriod] = useState<BusinessKpiPeriod>("24h");
  const [brandId, setBrandId] = useState<string>("all");
  const [query, setQuery] = useState("Show me the biggest business changes by brand and highlight anything worth action.");
  const [scheduleDay, setScheduleDay] = useState("1");
  const [scheduleTime, setScheduleTime] = useState("08:00");
  const [scheduleTimezone, setScheduleTimezone] = useState("Local time");
  const [savedReportName, setSavedReportName] = useState("Monthly brand review");
  const [savedReportNote, setSavedReportNote] = useState("Use the executive snapshot, grouped by brand, and send it monthly.");
  const [savedVariationsList, setSavedVariationsList] = useState(savedVariations);

  const scheduleSummary = useMemo(() => {
    const suffix = scheduleDay === "1" ? "st" : scheduleDay === "2" ? "nd" : scheduleDay === "3" ? "rd" : "th";
    return `Scheduled for the ${scheduleDay}${suffix} day of every month at ${scheduleTime} (${scheduleTimezone})`;
  }, [scheduleDay, scheduleTime, scheduleTimezone]);

  const addSavedVariation = () => {
    if (!savedReportName.trim()) return;
    setSavedVariationsList((current) => [
      { name: savedReportName.trim(), note: savedReportNote.trim(), cadence: scheduleSummary },
      ...current,
    ]);
  };

  return (
    <div className="space-y-6 overflow-x-hidden w-full max-w-none" data-testid="brand-iq-content">
      <Card className="border-fuchsia-200 bg-fuchsia-50/50 dark:bg-fuchsia-950/20">
        <CardHeader className="space-y-3">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="h-5 w-5 text-fuchsia-600" />
            <CardTitle className="min-w-0 break-words">
              Business intelligence for people who need the story, not just the numbers
            </CardTitle>
          </div>
          <CardDescription className="max-w-full sm:max-w-3xl break-words">
            BrandIQ is built for MVNOs, brands, fintechs, IoT teams, and operators that need one place to make
            sense of the business. It brings together revenue, usage, traffic, support, and subscriber behavior in a
            format that is easy to scan and act on.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 grid-cols-1 md:grid-cols-2 xl:grid-cols-3">
          {insightCards.map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.title} className="min-w-0 rounded-lg border bg-background p-4 shadow-sm">
                <div className="flex items-center gap-2 mb-2">
                  <Icon className="h-4 w-4 text-fuchsia-600" />
                  <div className="font-medium break-words">{card.title}</div>
                </div>
                <div className="text-sm text-muted-foreground break-words">{card.description}</div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div className="grid gap-4 grid-cols-1 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Target className="h-5 w-5 text-fuchsia-600" />
              What BrandIQ covers
            </CardTitle>
            <CardDescription>The reporting layer should help someone quickly understand the whole picture.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm min-w-0">
            {intelligenceAreas.map((item) => (
              <div key={item} className="flex items-start gap-2 rounded-lg border p-3 min-w-0">
                <ShieldCheck className="h-4 w-4 text-fuchsia-600" />
                <span className="break-words">{item}</span>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Globe className="h-5 w-5 text-fuchsia-600" />
              Suggested questions
            </CardTitle>
            <CardDescription>Useful starting points for a business review or investigation.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 min-w-0">
            {suggestedQuestions.map((question) => (
              <Button
                key={question}
                variant="ghost"
                className="w-full justify-start h-auto py-3 text-left font-normal min-w-0"
              >
                <span className="text-sm whitespace-normal break-words">{question}</span>
              </Button>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <RadioTower className="h-5 w-5 text-fuchsia-600" />
              Built for action
            </CardTitle>
            <CardDescription>Use BrandIQ to spot what matters, then move into the right admin workflow.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground min-w-0">
            <div>• Compare brands, segments, and time periods.</div>
            <div>• Spot revenue, usage, and support changes early.</div>
            <div>• Move from insight to report to query without leaving Admin.</div>
          </CardContent>
        </Card>
      </div>

      <div className="w-full min-w-0">
        <div className="space-y-4">
          <BrandIqReportSuite />

          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <LineChart className="h-5 w-5" />
                  Business KPIs
                </CardTitle>
                <CardDescription>
                  Same business view as the Admin Network Dashboard, with a brand-focused lens.
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-2 max-w-full">
                {(["1h", "6h", "12h", "24h", "48h", "7d", "30d"] as BusinessKpiPeriod[]).map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={period === value ? "default" : "outline"}
                    onClick={() => setPeriod(value)}
                    className="text-xs px-2"
                  >
                    {value.toUpperCase()}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="min-w-0">
              <BusinessKpisSection
                period={period}
                onPeriodChange={setPeriod}
                brandId={brandId}
                onBrandChange={setBrandId}
                showPeriodSelector={false}
              />
            </CardContent>
          </Card>

          <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
          <Card className="md:col-span-2">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ClipboardList className="h-5 w-5 text-fuchsia-600" />
                  Canned reports
                </CardTitle>
                <CardDescription>Fast answers for weekly reviews, leadership updates, and operational checks.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 min-w-0">
                <div className="space-y-3">
                  {cannedReports.map((report) => (
                    <div key={report.title} className="min-w-0 rounded-lg border p-3">
                      <div className="flex items-start justify-between gap-3 min-w-0">
                        <div className="min-w-0">
                          <div className="font-medium break-words">{report.title}</div>
                          <div className="text-sm text-muted-foreground mt-1 break-words">{report.summary}</div>
                        </div>
                        <div className="flex flex-col items-end gap-2 shrink-0 max-w-[45%]">
                          <Badge variant="secondary" className="whitespace-normal text-center">
                            {report.label}
                          </Badge>
                          <DemoReportButton reportKey={report.demoKey} />
                        </div>
                      </div>
                    </div>
                  ))}
                  {advancedCannedReports.map((report) => (
                    <div key={report.id} className="min-w-0 rounded-lg border p-3" data-testid={`canned-report-${report.id}`}>
                      <div className="flex items-start justify-between gap-3 min-w-0">
                        <div className="min-w-0">
                          <div className="font-medium break-words flex items-center gap-2 flex-wrap">
                            {report.title}
                            <Badge variant="outline">Coming soon</Badge>
                          </div>
                          <div className="text-sm text-muted-foreground mt-1 break-words">{report.summary}</div>
                          <div className="text-xs text-muted-foreground mt-1 break-words italic">
                            Privacy approach: {report.privacyApproach}
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-2 shrink-0">
                          <div className="flex items-center gap-1">
                            <Badge variant="secondary" className="max-w-[45%] sm:max-w-none whitespace-normal text-center">
                              {report.label}
                            </Badge>
                            <InfoPopover title={report.title} testId={`info-canned-${report.id}`}>
                              <div>{report.fullDefinition}</div>
                            </InfoPopover>
                          </div>
                          <DemoReportButton reportKey={`brandiq-adv-${report.id}`} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="rounded-lg border bg-muted/30 p-4 space-y-4">
                  <div className="flex items-center gap-2">
                    <CalendarDays className="h-4 w-4 text-fuchsia-600" />
                    <div className="font-medium">Schedule</div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-2">
                      <div className="text-sm font-medium">Day of month</div>
                      <select
                        className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                        value={scheduleDay}
                        onChange={(e) => setScheduleDay(e.target.value)}
                      >
                        {Array.from({ length: 28 }, (_, idx) => String(idx + 1)).map((day) => (
                          <option key={day} value={day}>
                            {day}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <div className="text-sm font-medium">Time</div>
                      <input
                        type="time"
                        value={scheduleTime}
                        onChange={(e) => setScheduleTime(e.target.value)}
                        className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                      />
                    </div>
                    <div className="space-y-2">
                      <div className="text-sm font-medium">Timezone</div>
                      <input
                        value={scheduleTimezone}
                        onChange={(e) => setScheduleTimezone(e.target.value)}
                        className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                      />
                    </div>
                  </div>
                  <div className="flex items-start gap-2 rounded-md border bg-background p-3 text-sm">
                    <CheckCircle2 className="h-4 w-4 text-fuchsia-600 mt-0.5 shrink-0" />
                    <span className="break-words">
                      Starts on the first day of the calendar month by default, and repeats monthly unless you change it.
                    </span>
                  </div>
                  <div className="text-sm text-muted-foreground break-words">{scheduleSummary}</div>
                </div>

                <div className="rounded-lg border p-4 space-y-4">
                  <div className="flex items-center gap-2">
                    <Save className="h-4 w-4 text-fuchsia-600" />
                    <div className="font-medium">Save your own variation</div>
                  </div>
                  <div className="grid gap-3">
                    <input
                      value={savedReportName}
                      onChange={(e) => setSavedReportName(e.target.value)}
                      className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                      placeholder="Report name"
                    />
                    <Textarea
                      value={savedReportNote}
                      onChange={(e) => setSavedReportNote(e.target.value)}
                      rows={3}
                      className="min-h-[90px]"
                      placeholder="What should this version include?"
                    />
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Button type="button" className="w-full sm:w-auto" onClick={addSavedVariation}>
                      Save variation
                      <ChevronRight className="h-4 w-4 ml-2" />
                    </Button>
                    <Button type="button" variant="outline" className="w-full sm:w-auto">
                      Use monthly default
                    </Button>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="text-sm font-medium">Saved variations</div>
                  {savedVariationsList.map((variation) => (
                    <div key={variation.name} className="rounded-lg border p-3">
                      <div className="flex flex-col gap-1">
                        <div className="font-medium break-words">{variation.name}</div>
                        <div className="text-sm text-muted-foreground break-words">{variation.note}</div>
                        <Badge variant="outline" className="w-fit mt-1">
                          {variation.cadence}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

          <DeviceInsightsCard period={period} brandId={brandId} demoMode={false} />

          <ApplicationUsageCard period={period} brandId={brandId} demoMode={false} />

          <TopAppsOverTimeCard period={period} brandId={brandId} demoMode={false} />

          <LocationInsightsCard period={period} brandId={brandId} demoMode={false} />

          <Card className="md:col-span-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Globe className="h-5 w-5 text-fuchsia-600" />
                Mobility and geography
              </CardTitle>
              <CardDescription>
                A heat-map style view for where users move, spend weekends, and show lifestyle patterns.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 min-w-0">
              <div className="grid gap-3 sm:grid-cols-2">
                {geoHighlights.map((item) => (
                  <div key={item} className="flex items-start gap-2 rounded-lg border p-3">
                    <Globe className="h-4 w-4 text-fuchsia-600 mt-0.5 shrink-0" />
                    <span className="text-sm break-words">{item}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-lg border bg-gradient-to-br from-fuchsia-50 to-background p-4">
                <div className="mb-3 flex items-center gap-2">
                  <div className="h-3 w-3 rounded-full bg-fuchsia-600" />
                  <div className="text-sm font-medium">Mobility heat map</div>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {["Home", "Commute", "Weekend", "Travel"].map((label, idx) => (
                    <div
                      key={label}
                      className="aspect-square rounded-lg border flex items-center justify-center text-center text-xs font-medium p-2"
                      style={{
                        background:
                          idx === 0
                            ? "rgba(217, 70, 239, 0.08)"
                            : idx === 1
                              ? "rgba(217, 70, 239, 0.16)"
                              : idx === 2
                                ? "rgba(217, 70, 239, 0.24)"
                                : "rgba(217, 70, 239, 0.34)",
                      }}
                    >
                      {label}
                    </div>
                  ))}
                </div>
                <div className="mt-3 text-sm text-muted-foreground">
                  Higher intensity means more time outside the usual home area or more movement across places.
                </div>
              </div>
            </CardContent>
          </Card>

            <Card className="md:col-span-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <MoonStar className="h-5 w-5 text-fuchsia-600" />
                Lifestyle flashcards
              </CardTitle>
              <CardDescription>
                Non-network insights about movement, sleep, and daily rhythm in one quick scan.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 min-w-0">
              {lifestyleFlashcards.map((card) => {
                const Icon = card.icon;
                return (
                  <div key={card.title} className="rounded-lg border p-4 min-w-0">
                    <div className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-fuchsia-600" />
                      <div className="text-sm font-medium">{card.title}</div>
                    </div>
                    <div className="mt-2 text-2xl font-bold">{card.stat}</div>
                    <div className="mt-1 text-sm text-muted-foreground break-words">{card.text}</div>
                  </div>
                );
              })}
            </CardContent>
          </Card>

            <Card className="md:col-span-2">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <FileSearch className="h-5 w-5 text-fuchsia-600" />
                  New query
                </CardTitle>
                <CardDescription>Ask a new question when the canned reports are not enough.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 min-w-0">
                <Textarea value={query} onChange={(e) => setQuery(e.target.value)} rows={6} className="min-h-[140px]" />
                <div className="flex flex-col sm:flex-row gap-2">
                  <Button type="button" className="w-full sm:w-auto">
                    Run query
                    <ChevronRight className="h-4 w-4 ml-2" />
                  </Button>
                <Button type="button" variant="outline" className="w-full sm:w-auto">Save report variation</Button>
                </div>
                <div className="text-sm text-muted-foreground break-words">
                  Try asking for churn drivers, usage spikes, high-value segments, activation issues, or business changes
                  by brand.
                </div>
              </CardContent>
            </Card>
          </div>

          <AdvancedNetworkInsightsSection demoMode={false} />

          <ConsentLinkedInsightsSection framing="brandiq" />
        </div>
      </div>
    </div>
  );
}

async function downloadCardImage(elementId: string, fileName: string) {
  const element = document.getElementById(elementId);
  if (!element) return;
  const text = element.innerText || element.textContent || "";
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName.replace(/\.png$/i, ".txt");
  link.click();
  URL.revokeObjectURL(url);
}

function formatChange(change: number): string {
  const sign = change > 0 ? "+" : "";
  return `${sign}${change.toFixed(1)}%`;
}

function changeColor(change: number, invert = false): string {
  if (change === 0) return "text-muted-foreground";
  const positive = invert ? change < 0 : change > 0;
  return positive ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";
}

function ChangeBadge({ change, invert }: { change: number; invert?: boolean }) {
  const Icon = change === 0 ? Minus : change > 0 ? ArrowUp : ArrowDown;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${changeColor(change, invert)}`}>
      <Icon className="h-3 w-3" />
      {formatChange(change)}
    </span>
  );
}

function ShareBar({ value, max, color = "bg-fuchsia-500" }: { value: number; max: number; color?: string }) {
  const pct = max > 0 ? Math.max(2, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="h-2 w-full rounded-full bg-muted">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}


const isAllBrands = (brandId: string) => !brandId || brandId === "all";

interface ShareRow { label: string; share: number; change: number }
interface ModelRow { model: string; subs: number; change: number }
interface DeviceInsightsResp {
  period: PeriodKey;
  brandId: string | null;
  deviceTypes: ShareRow[];
  networkCapability: ShareRow[];
  simMix: ShareRow[];
  topModels: ModelRow[];
  totals: { activeSubscribers: number };
}

interface AppUsageResp {
  period: PeriodKey;
  brandId: string | null;
  categories: Array<{ category: string; current: number; previous: number }>;
  weekdayWeekend: Array<{ category: string; weekday: number; weekend: number }>;
  deviceTypeSplit: Array<{ category: string; ios: number; android: number }>;
  labelInsights: Array<{ title: string; value: string; note: string }>;
  totals: { activeSubscribers: number };
}

type RankChange = "up" | "down" | "new" | "dropped" | "flat";
interface TopAppRow {
  name: string;
  share: number;
  change: number;
  rank: number;
  prevRank: number | null;
  trend: number[];
  rankChange: RankChange;
}
interface TopAppsResp {
  period: PeriodKey;
  brandId: string | null;
  bucketCount: number;
  bucketLabel: "hour" | "day";
  apps: TopAppRow[];
}

interface ProviderRow {
  provider: string;
  current: number;
  previous: number;
  change: number;
}

interface ProviderInsightsResp {
  period: PeriodKey;
  brandId: string | null;
  providers: ProviderRow[];
  totals: { sessions: number; previousSessions: number };
}

function buildBrandIqUrl(base: string, period: PeriodKey, brandId: string): string {
  const params = new URLSearchParams({ period });
  if (!isAllBrands(brandId)) params.set("brandId", brandId);
  return `${base}?${params.toString()}`;
}

function CardLoading({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 rounded-lg border bg-muted/30 p-6 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" />
      Loading {label}…
    </div>
  );
}

function CardEmpty({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-dashed bg-muted/20 p-6 text-center text-sm text-muted-foreground">
      {message}
    </div>
  );
}

function DeviceInsightsCard({ period, brandId, demoMode }: { period: PeriodKey; brandId: string; demoMode: boolean }) {
  const query = useQuery<DeviceInsightsResp>({
    queryKey: ["/api/admin/brand-iq/device-insights", period, brandId],
    queryFn: async () => {
      const res = await fetch(buildBrandIqUrl("/api/admin/brand-iq/device-insights", period, brandId), { credentials: "include" });
      if (!res.ok) throw new Error(`Failed to load device insights (${res.status})`);
      return res.json();
    },
  });

  const data = query.data;
  const fiveG = data?.networkCapability.find((n) => n.label === "5G");
  const eSim = data?.simMix.find((s) => s.label === "eSIM");
  const maxSubs = Math.max(1, ...(data?.topModels.map((m) => m.subs) ?? [0]));

  const callout = (() => {
    if (!data) return "";
    if (fiveG && fiveG.change > 1) {
      return `5G-capable usage grew ${formatChange(fiveG.change)} — consider promoting 5G plans and boosters to this growing segment.`;
    }
    if (eSim && eSim.change > 1) {
      return `eSIM share is up ${formatChange(eSim.change)} — a great moment to nudge new activations to eSIM-first onboarding.`;
    }
    return "Device mix is steady this period. Watch the iOS / Android split for any unusual swing before adjusting campaigns.";
  })();

  const hasAny = !!data && (
    data.deviceTypes.length > 0 ||
    data.networkCapability.length > 0 ||
    data.simMix.length > 0 ||
    data.topModels.length > 0
  );

  return (
    <Card className="md:col-span-2">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="h-5 w-5 text-fuchsia-600" />
            Device insights
          </CardTitle>
          <CardDescription>
            How subscribers split across device types, top models, network capability, and SIM form factor — with change versus the prior period.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DemoReportButton reportKey="brandiq-device-insights" />
          <Button type="button" variant="outline" size="sm" onClick={() => downloadCardImage("brand-iq-device-card", "brand-iq-device-insights.png")}>
            <ArrowDownToLine className="mr-2 h-4 w-4" />
            Download image
          </Button>
        </div>
      </CardHeader>
      <CardContent id="brand-iq-device-card" className="space-y-4 min-w-0">
        {query.isLoading ? (
          <CardLoading label="device insights" />
        ) : query.isError ? (
          <CardEmpty message="Couldn't load device insights. Try again in a moment." />
        ) : !hasAny ? (
          data && !demoMode ? (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-lg border p-4 space-y-3 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Smartphone className="h-4 w-4 text-fuchsia-600" />
                  Device type mix
                </div>
                <div className="text-xs text-muted-foreground">Live device data is still loading for this period.</div>
              </div>
              <div className="rounded-lg border p-4 space-y-3 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Signal className="h-4 w-4 text-fuchsia-600" />
                  Network capability
                </div>
                <div className="text-xs text-muted-foreground">Live network data is still loading for this period.</div>
              </div>
            </div>
          ) : demoMode ? (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-lg border p-4 space-y-3 min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Smartphone className="h-4 w-4 text-fuchsia-600" />
                    Device type mix
                  </div>
                  {demoBrandIqData.device.deviceTypes.map((t) => (
                    <div key={t.label} className="space-y-1">
                      <div className="flex items-center justify-between text-sm">
                        <span className="font-medium">{t.label}</span>
                        <span className="flex items-center gap-2 text-muted-foreground">
                          <span>{t.share}%</span>
                          <ChangeBadge change={t.change} />
                        </span>
                      </div>
                      <ShareBar value={t.share} max={100} />
                    </div>
                  ))}
                </div>
                <div className="rounded-lg border p-4 space-y-3 min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Signal className="h-4 w-4 text-fuchsia-600" />
                    Network capability
                  </div>
                  {demoBrandIqData.device.networkCapability.map((n) => (
                    <div key={n.label} className="space-y-1">
                      <div className="flex items-center justify-between text-sm">
                        <span className="font-medium">{n.label}</span>
                        <span className="flex items-center gap-2 text-muted-foreground">
                          <span>{n.share}%</span>
                          <ChangeBadge change={n.change} />
                        </span>
                      </div>
                      <ShareBar value={n.share} max={100} color="bg-fuchsia-400" />
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <CardEmpty message={isAllBrands(brandId)
              ? "No device data is available for the selected period yet."
              : "No device data for this brand and period yet."} />
          )
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-lg border p-4 space-y-3 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Smartphone className="h-4 w-4 text-fuchsia-600" />
                  Device type mix
                </div>
                {data!.deviceTypes.length === 0 ? (
                  <div className="text-xs text-muted-foreground">No device-type signal in this window.</div>
                ) : (
                  <div className="space-y-2">
                    {data!.deviceTypes.map((t) => (
                      <div key={t.label} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium">{t.label}</span>
                          <span className="flex items-center gap-2 text-muted-foreground">
                            <span>{t.share}%</span>
                            <ChangeBadge change={t.change} />
                          </span>
                        </div>
                        <ShareBar value={t.share} max={100} />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border p-4 space-y-3 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Signal className="h-4 w-4 text-fuchsia-600" />
                  Network capability
                </div>
                {data!.networkCapability.length === 0 ? (
                  <div className="text-xs text-muted-foreground">No network sessions recorded in this window.</div>
                ) : (
                  <div className="space-y-2">
                    {data!.networkCapability.map((n) => (
                      <div key={n.label} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium">{n.label}</span>
                          <span className="flex items-center gap-2 text-muted-foreground">
                            <span>{n.share}%</span>
                            <ChangeBadge change={n.change} />
                          </span>
                        </div>
                        <ShareBar value={n.share} max={100} color="bg-fuchsia-400" />
                      </div>
                    ))}
                  </div>
                )}
                <div className="pt-2 mt-2 border-t space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <CreditCard className="h-4 w-4 text-fuchsia-600" />
                    eSIM vs physical SIM
                  </div>
                  {data!.simMix.length === 0 ? (
                    <div className="text-xs text-muted-foreground">No active subscribers in this period.</div>
                  ) : (
                    data!.simMix.map((s) => (
                      <div key={s.label} className="flex items-center justify-between text-sm">
                        <span>{s.label}</span>
                        <span className="flex items-center gap-2 text-muted-foreground">
                          <span>{s.share}%</span>
                          <ChangeBadge change={s.change} />
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div className="rounded-lg border p-4 min-w-0">
              <div className="flex items-center gap-2 text-sm font-medium mb-3">
                <Wifi className="h-4 w-4 text-fuchsia-600" />
                Top device models by active subscribers
              </div>
              {data!.topModels.length === 0 ? (
                <div className="text-xs text-muted-foreground">No device model registrations in this window.</div>
              ) : (
                <div className="space-y-2">
                  {data!.topModels.map((m) => (
                    <div key={m.model} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">{m.model}</div>
                        <ShareBar value={m.subs} max={maxSubs} color="bg-fuchsia-500" />
                      </div>
                      <div className="text-sm text-muted-foreground tabular-nums">
                        {m.subs.toLocaleString()}
                      </div>
                      <ChangeBadge change={m.change} />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border bg-fuchsia-50/60 dark:bg-fuchsia-950/20 p-4 text-sm">
              <div className="font-medium mb-1 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-fuchsia-600" />
                What this means
              </div>
              <div className="text-muted-foreground break-words">{callout}</div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ApplicationUsageCard({ period, brandId, demoMode }: { period: PeriodKey; brandId: string; demoMode: boolean }) {
  const query = useQuery<AppUsageResp>({
    queryKey: ["/api/admin/brand-iq/app-usage", period, brandId],
    queryFn: async () => {
      const res = await fetch(buildBrandIqUrl("/api/admin/brand-iq/app-usage", period, brandId), { credentials: "include" });
      if (!res.ok) throw new Error(`Failed to load app usage (${res.status})`);
      return res.json();
    },
  });

  const data = query.data;
  const categories = data?.categories ?? [];
  const weekdayWeekend = data?.weekdayWeekend ?? [];
  const deviceSplit = data?.deviceTypeSplit ?? [];
  const labelInsights = data?.labelInsights ?? [];
  const maxCat = Math.max(1, ...categories.map((c) => Math.max(c.current, c.previous)));
  const maxWW = Math.max(1, ...weekdayWeekend.map((c) => Math.max(c.weekday, c.weekend)));
  const maxDev = Math.max(1, ...deviceSplit.map((c) => Math.max(c.ios, c.android)));
  const hasAny = categories.length > 0;

  return (
    <Card className="md:col-span-2">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <RadioTower className="h-5 w-5 text-fuchsia-600" />
            Application usage
          </CardTitle>
          <CardDescription>
            Compare app categories this period vs the previous one, see how weekday and weekend split, and how usage breaks down by device type.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DemoReportButton reportKey="brandiq-app-usage" />
          <Button type="button" variant="outline" size="sm" onClick={() => downloadCardImage("brand-iq-app-usage-card", "brand-iq-application-usage.png")}>
            <ArrowDownToLine className="mr-2 h-4 w-4" />
            Download image
          </Button>
        </div>
      </CardHeader>
      <CardContent id="brand-iq-app-usage-card" className="space-y-4 min-w-0">
        {query.isLoading ? (
          <CardLoading label="application usage" />
        ) : query.isError ? (
          <CardEmpty message="Couldn't load application usage. Try again in a moment." />
        ) : !hasAny ? (
          data && !demoMode ? (
            <>
              {labelInsights.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-3">
                  {labelInsights.map((item) => (
                    <div key={item.title} className="rounded-lg border p-3 min-w-0">
                      <div className="text-xs uppercase tracking-wide text-muted-foreground">{item.title}</div>
                      <div className="mt-2 text-2xl font-bold text-fuchsia-600">{item.value}</div>
                      <div className="mt-1 text-sm text-muted-foreground break-words">{item.note}</div>
                    </div>
                  ))}
                </div>
              )}
              <CardEmpty message="Live application usage is loading more detailed breakdowns for this period." />
            </>
          ) : demoMode ? (
            <>
              {demoBrandIqData.appUsage.labelInsights.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-3">
                  {demoBrandIqData.appUsage.labelInsights.map((item) => (
                    <div key={item.title} className="rounded-lg border p-3 min-w-0">
                      <div className="text-xs uppercase tracking-wide text-muted-foreground">{item.title}</div>
                      <div className="mt-2 text-2xl font-bold text-fuchsia-600">{item.value}</div>
                      <div className="mt-1 text-sm text-muted-foreground break-words">{item.note}</div>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-lg border p-4 min-w-0">
                  <div className="text-sm font-medium mb-3">This period vs previous period</div>
                  <div className="space-y-2">
                    {demoBrandIqData.appUsage.categories.map((row) => (
                      <div key={row.category} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium truncate">{row.category}</div>
                          <div className="flex items-center gap-2 mt-1">
                            <div className="flex-1">
                              <ShareBar value={row.current} max={Math.max(...demoBrandIqData.appUsage.categories.map((c) => Math.max(c.current, c.previous)))} color="bg-fuchsia-500" />
                              <div className="mt-1">
                                <ShareBar value={row.previous} max={Math.max(...demoBrandIqData.appUsage.categories.map((c) => Math.max(c.current, c.previous)))} color="bg-fuchsia-300" />
                              </div>
                            </div>
                          </div>
                        </div>
                        <div className="text-right text-xs tabular-nums">
                          <div className="font-medium">{row.current}% <span className="text-muted-foreground font-normal">/ {row.previous}%</span></div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-lg border p-4 min-w-0">
                  <div className="text-sm font-medium mb-3">By device type</div>
                  <div className="space-y-2">
                    {demoBrandIqData.appUsage.deviceTypeSplit.map((row) => (
                      <div key={row.category} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium truncate">{row.category}</span>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            iOS {row.ios}% • Android {row.android}%
                          </span>
                        </div>
                        <ShareBar value={row.ios} max={100} color="bg-fuchsia-500" />
                        <ShareBar value={row.android} max={100} color="bg-fuchsia-300" />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              <div className="rounded-lg border p-4 min-w-0">
                <div className="text-sm font-medium mb-3">Weekday vs weekend</div>
                <div className="space-y-2">
                  {demoBrandIqData.appUsage.weekdayWeekend.map((row) => (
                    <div key={row.category} className="space-y-1">
                      <div className="flex items-center justify-between text-sm">
                        <span className="font-medium truncate">{row.category}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          WD {row.weekday}% • WE {row.weekend}%
                        </span>
                      </div>
                      <ShareBar value={row.weekday} max={100} color="bg-fuchsia-500" />
                      <ShareBar value={row.weekend} max={100} color="bg-fuchsia-300" />
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <CardEmpty message={isAllBrands(brandId)
              ? "No application usage signal is available for the selected period yet."
              : "No application usage data for this brand and period yet."} />
          )
        ) : (
          <>
            {labelInsights.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-3">
                {labelInsights.map((item) => (
                  <div key={item.title} className="rounded-lg border p-3 min-w-0">
                    <div className="text-xs uppercase tracking-wide text-muted-foreground">{item.title}</div>
                    <div className="mt-2 text-2xl font-bold text-fuchsia-600">{item.value}</div>
                    <div className="mt-1 text-sm text-muted-foreground break-words">{item.note}</div>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-lg border p-4 min-w-0">
              <div className="text-sm font-medium mb-3">This period vs previous period</div>
              <div className="space-y-2">
                {categories.map((row) => {
                  const delta = +(row.current - row.previous).toFixed(1);
                  const pct = row.previous > 0 ? (delta / row.previous) * 100 : 0;
                  return (
                    <div key={row.category} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">{row.category}</div>
                        <div className="flex items-center gap-2 mt-1">
                          <div className="flex-1">
                            <ShareBar value={row.current} max={maxCat} color="bg-fuchsia-500" />
                            <div className="mt-1">
                              <ShareBar value={row.previous} max={maxCat} color="bg-fuchsia-300" />
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="text-right text-xs tabular-nums">
                        <div className="font-medium">{row.current}% <span className="text-muted-foreground font-normal">/ {row.previous}%</span></div>
                        <div className="flex items-center justify-end gap-1 mt-0.5">
                          <span className={changeColor(delta)}>{delta > 0 ? "+" : ""}{delta}pp</span>
                          <ChangeBadge change={Number(pct.toFixed(1))} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center gap-4 mt-3 text-xs text-muted-foreground">
                <span className="flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm bg-fuchsia-500" /> This period</span>
                <span className="flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm bg-fuchsia-300" /> Previous</span>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-lg border p-4 min-w-0">
                <div className="text-sm font-medium mb-3">Weekday vs weekend</div>
                {weekdayWeekend.length === 0 ? (
                  <div className="text-xs text-muted-foreground">Not enough network session data for weekday/weekend split.</div>
                ) : (
                  <div className="space-y-2">
                    {weekdayWeekend.map((row) => (
                      <div key={row.category} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium truncate">{row.category}</span>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            WD {row.weekday}% • WE {row.weekend}%
                          </span>
                        </div>
                        <ShareBar value={row.weekday} max={maxWW} color="bg-fuchsia-500" />
                        <ShareBar value={row.weekend} max={maxWW} color="bg-fuchsia-300" />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border p-4 min-w-0">
                <div className="text-sm font-medium mb-3">By device type</div>
                {deviceSplit.length === 0 ? (
                  <div className="text-xs text-muted-foreground">Not enough device data for the device-type split.</div>
                ) : (
                  <div className="space-y-2">
                    {deviceSplit.map((row) => (
                      <div key={row.category} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium truncate">{row.category}</span>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            iOS {row.ios}% • Android {row.android}%
                          </span>
                        </div>
                        <ShareBar value={row.ios} max={maxDev} color="bg-fuchsia-500" />
                        <ShareBar value={row.android} max={maxDev} color="bg-fuchsia-300" />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function MiniSparkline({ values, color = "rgb(217 70 239)" }: { values: number[]; color?: string }) {
  if (values.length < 2) return <div className="h-6 w-20" />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const w = 80;
  const h = 24;
  const step = w / (values.length - 1);
  const d = values
    .map((v, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)} ${(h - ((v - min) / range) * h).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-6 w-20" preserveAspectRatio="none">
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function RankBadge({ change, prevRank, rank }: { change: RankChange; prevRank: number | null; rank: number }) {
  if (change === "new") {
    return <Badge className="bg-fuchsia-600 hover:bg-fuchsia-600 text-white text-xs">NEW</Badge>;
  }
  if (change === "dropped") {
    return <Badge variant="outline" className="text-xs text-muted-foreground">Out</Badge>;
  }
  if (change === "flat" || prevRank == null) {
    return (
      <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
        <Minus className="h-3 w-3" />0
      </span>
    );
  }
  const diff = prevRank - rank;
  const up = diff > 0;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${up ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
      {up ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
      {Math.abs(diff)}
    </span>
  );
}

function TopAppsOverTimeCard({ period, brandId, demoMode }: { period: PeriodKey; brandId: string; demoMode: boolean }) {
  const query = useQuery<TopAppsResp>({
    queryKey: ["/api/admin/brand-iq/top-apps", period, brandId],
    queryFn: async () => {
      const res = await fetch(buildBrandIqUrl("/api/admin/brand-iq/top-apps", period, brandId), { credentials: "include" });
      if (!res.ok) throw new Error(`Failed to load top apps (${res.status})`);
      return res.json();
    },
  });

  const apps = query.data?.apps ?? [];
  const bucketCount = apps[0]?.trend.length ?? 0;
  const bucketLabel = query.data?.bucketLabel ?? (period.endsWith("d") ? "day" : "hour");

  const palette = [
    "#a21caf", "#c026d3", "#d946ef", "#e879f9", "#f0abfc",
    "#86198f", "#701a75", "#9333ea", "#7c3aed", "#6d28d9",
  ];
  const chartW = 600;
  const chartH = 180;
  const stepX = bucketCount > 1 ? chartW / (bucketCount - 1) : 0;
  const allVals = apps.flatMap((a) => a.trend);
  const maxV = Math.max(...allVals, 1);

  return (
    <Card className="md:col-span-2">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-fuchsia-600" />
            Top 10 applications over time
          </CardTitle>
          <CardDescription>
            The 10 apps driving the most traffic in the selected period, with rank movement vs the prior period and how their share trends across the window.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DemoReportButton reportKey="brandiq-top-apps" />
          <Button type="button" variant="outline" size="sm" onClick={() => downloadCardImage("brand-iq-top-apps-card", "brand-iq-top-apps.png")}>
            <ArrowDownToLine className="mr-2 h-4 w-4" />
            Download image
          </Button>
        </div>
      </CardHeader>
      <CardContent id="brand-iq-top-apps-card" className="space-y-4 min-w-0">
        {query.isLoading ? (
          <CardLoading label="top applications" />
        ) : query.isError ? (
          <CardEmpty message="Couldn't load top applications. Try again in a moment." />
        ) : apps.length === 0 ? (
          demoMode ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[560px]">
                  <thead>
                    <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <th className="py-2 pr-3 w-10">#</th>
                      <th className="py-2 pr-3">App</th>
                      <th className="py-2 pr-3 text-right">Share</th>
                      <th className="py-2 pr-3 text-right">Change</th>
                      <th className="py-2 pr-3 text-right">Rank</th>
                      <th className="py-2 pr-0 text-right">Trend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {demoBrandIqData.topApps.apps.map((a, idx) => (
                      <tr key={a.name} className="border-b last:border-0">
                        <td className="py-2 pr-3 tabular-nums font-medium">{a.rank}</td>
                        <td className="py-2 pr-3">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="inline-block h-2 w-2 rounded-full shrink-0" style={{ background: ["#a21caf", "#c026d3", "#d946ef"][idx % 3] }} />
                            <span className="font-medium truncate">{a.name}</span>
                          </div>
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{a.share.toFixed(1)}%</td>
                        <td className="py-2 pr-3 text-right"><ChangeBadge change={a.change} /></td>
                        <td className="py-2 pr-3 text-right">{a.rank}</td>
                        <td className="py-2 pr-0 text-right">
                          <div className="inline-block"><MiniSparkline values={a.trend} color={["#a21caf", "#c026d3", "#d946ef"][idx % 3]} /></div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <CardEmpty message={isAllBrands(brandId)
              ? "No application traffic signal is available for the selected period yet."
              : "No application traffic for this brand and period yet."} />
          )
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[560px]">
                <thead>
                  <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pr-3 w-10">#</th>
                    <th className="py-2 pr-3">App</th>
                    <th className="py-2 pr-3 text-right">Share</th>
                    <th className="py-2 pr-3 text-right">Change</th>
                    <th className="py-2 pr-3 text-right">Rank</th>
                    <th className="py-2 pr-0 text-right">Trend</th>
                  </tr>
                </thead>
                <tbody>
                  {apps.map((a, idx) => (
                    <tr key={a.name} className="border-b last:border-0">
                      <td className="py-2 pr-3 tabular-nums font-medium">{a.rank}</td>
                      <td className="py-2 pr-3">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="inline-block h-2 w-2 rounded-full shrink-0" style={{ background: palette[idx % palette.length] }} />
                          <span className="font-medium truncate">{a.name}</span>
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{a.share.toFixed(1)}%</td>
                      <td className="py-2 pr-3 text-right">
                        <ChangeBadge change={a.change} />
                      </td>
                      <td className="py-2 pr-3 text-right">
                        <RankBadge change={a.rankChange} prevRank={a.prevRank} rank={a.rank} />
                      </td>
                      <td className="py-2 pr-0 text-right">
                        <div className="inline-block">
                          <MiniSparkline values={a.trend} color={palette[idx % palette.length]} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border p-4 min-w-0">
              <div className="text-sm font-medium mb-3">Share over time — top 10 apps</div>
              <div className="overflow-x-auto">
                <svg
                  viewBox={`0 0 ${chartW} ${chartH}`}
                  className="w-full h-44 min-w-[480px]"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label="Top 10 applications share over time"
                >
                  {[0.25, 0.5, 0.75].map((g) => (
                    <line key={g} x1={0} x2={chartW} y1={chartH * g} y2={chartH * g} stroke="currentColor" strokeOpacity={0.08} />
                  ))}
                  {apps.map((a, idx) => {
                    const d = a.trend
                      .map((v, i) => `${i === 0 ? "M" : "L"}${(i * stepX).toFixed(1)} ${(chartH - (v / maxV) * chartH).toFixed(1)}`)
                      .join(" ");
                    return (
                      <path
                        key={a.name}
                        d={d}
                        fill="none"
                        stroke={palette[idx % palette.length]}
                        strokeWidth={1.75}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  })}
                </svg>
              </div>
              <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {apps.map((a, idx) => (
                  <span key={a.name} className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ background: palette[idx % palette.length] }} />
                    <span>{a.name}</span>
                  </span>
                ))}
              </div>
              <div className="mt-2 text-xs text-muted-foreground">
                Each line shows the app's share of traffic across the last {bucketCount} {bucketLabel}-sized buckets in the selected period.
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function InternetProviderCard({ period, brandId, demoMode }: { period: PeriodKey; brandId: string; demoMode: boolean }) {
  const query = useQuery<ProviderInsightsResp>({
    queryKey: ["/api/admin/brand-iq/provider-insights", period, brandId],
    queryFn: async () => {
      const res = await fetch(buildBrandIqUrl("/api/admin/brand-iq/provider-insights", period, brandId), { credentials: "include" });
      if (!res.ok) throw new Error(`Failed to load provider insights (${res.status})`);
      return res.json();
    },
  });

  const providers = query.data?.providers ?? [];
  const max = Math.max(1, ...providers.map((p) => Math.max(p.current, p.previous)));

  return (
    <Card className="md:col-span-2">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <Globe2 className="h-5 w-5 text-fuchsia-600" />
            Internet provider reporting
          </CardTitle>
          <CardDescription>
            See which internet providers are showing up in network sessions, how they compare to the previous period, and where the strongest shifts are.
          </CardDescription>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => downloadCardImage("brand-iq-provider-card", "brand-iq-provider-reporting.png")}>
          <ArrowDownToLine className="mr-2 h-4 w-4" />
          Download image
        </Button>
      </CardHeader>
      <CardContent id="brand-iq-provider-card" className="space-y-4 min-w-0">
        {query.isLoading ? (
          <CardLoading label="internet provider reporting" />
        ) : query.isError ? (
          <CardEmpty message="Couldn't load internet provider reporting. Try again in a moment." />
        ) : providers.length === 0 ? (
          query.data && !demoMode ? (
            <CardEmpty message={isAllBrands(brandId)
              ? "No internet provider data is available for the selected period yet."
              : "No internet provider data for this brand and period yet."} />
          ) : demoMode ? (
            <div className="grid gap-3 md:grid-cols-2">
              {demoBrandIqData.providers.map((provider) => (
                <div key={provider.provider} className="rounded-lg border p-4 space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-3">
                    <div className="font-medium truncate">{provider.provider}</div>
                    <ChangeBadge change={provider.change} />
                  </div>
                  <ShareBar value={provider.current} max={Math.max(1, ...demoBrandIqData.providers.map((p) => Math.max(p.current, p.previous)))} color="bg-fuchsia-500" />
                  <div className="flex items-center justify-between text-sm text-muted-foreground tabular-nums">
                    <span>{provider.current.toLocaleString()} sessions</span>
                    <span>{provider.previous.toLocaleString()} previous</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <CardEmpty message={isAllBrands(brandId)
              ? "No internet provider data is available for the selected period yet."
              : "No internet provider data for this brand and period yet."} />
          )
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {providers.map((provider) => (
              <div key={provider.provider} className="rounded-lg border p-4 space-y-2 min-w-0">
                <div className="flex items-center justify-between gap-3">
                  <div className="font-medium truncate">{provider.provider}</div>
                  <ChangeBadge change={provider.change} />
                </div>
                <ShareBar value={provider.current} max={max} color="bg-fuchsia-500" />
                <div className="flex items-center justify-between text-sm text-muted-foreground tabular-nums">
                  <span>{provider.current.toLocaleString()} sessions</span>
                  <span>{provider.previous.toLocaleString()} previous</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface LocationInsightsResp {
  period: PeriodKey;
  brandId: string | null;
  countries: Array<{ country: string; current: number; previous: number; change: number }>;
  cities: Array<{ city: string; current: number; previous: number; change: number }>;
  totals: { sessions: number; previousSessions: number };
}

function LocationInsightsCard({ period, brandId, demoMode }: { period: PeriodKey; brandId: string; demoMode: boolean }) {
  const query = useQuery<LocationInsightsResp>({
    queryKey: ["/api/admin/brand-iq/location-insights", period, brandId],
    queryFn: async () => {
      const res = await fetch(buildBrandIqUrl("/api/admin/brand-iq/location-insights", period, brandId), { credentials: "include" });
      if (!res.ok) throw new Error(`Failed to load location insights (${res.status})`);
      return res.json();
    },
  });

  const countries = query.data?.countries ?? [];
  const cities = query.data?.cities ?? [];
  const maxCountries = Math.max(1, ...countries.map((c) => Math.max(c.current, c.previous)));
  const maxCities = Math.max(1, ...cities.map((c) => Math.max(c.current, c.previous)));

  return (
    <Card className="md:col-span-2">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <Globe className="h-5 w-5 text-fuchsia-600" />
            Where the app is used
          </CardTitle>
          <CardDescription>
            Country and city breakdown from WNOC session data, with change versus the prior period.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DemoReportButton reportKey="brandiq-location-insights" />
          <Button type="button" variant="outline" size="sm" onClick={() => downloadCardImage("brand-iq-location-card", "brand-iq-location-insights.png")}>
            <ArrowDownToLine className="mr-2 h-4 w-4" />
            Download image
          </Button>
        </div>
      </CardHeader>
      <CardContent id="brand-iq-location-card" className="space-y-4 min-w-0">
        {query.isLoading ? (
          <CardLoading label="location insights" />
        ) : query.isError ? (
          <CardEmpty message="Couldn't load location insights. Try again in a moment." />
        ) : countries.length === 0 && cities.length === 0 ? (
          demoMode ? (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-lg border p-4 space-y-2 min-w-0">
                <div className="text-sm font-medium">Countries</div>
                {demoBrandIqData.location.countries.map((row) => (
                  <div key={row.country} className="space-y-1">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium truncate">{row.country}</span>
                      <span className="flex items-center gap-2 text-muted-foreground">
                        <span>{row.current}</span>
                        <ChangeBadge change={row.change} />
                      </span>
                    </div>
                    <ShareBar value={row.current} max={Math.max(1, ...demoBrandIqData.location.countries.map((c) => Math.max(c.current, c.previous)))} color="bg-fuchsia-500" />
                  </div>
                ))}
              </div>
              <div className="rounded-lg border p-4 space-y-2 min-w-0">
                <div className="text-sm font-medium">Cities</div>
                {demoBrandIqData.location.cities.map((row) => (
                  <div key={row.city} className="space-y-1">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium truncate">{row.city}</span>
                      <span className="flex items-center gap-2 text-muted-foreground">
                        <span>{row.current}</span>
                        <ChangeBadge change={row.change} />
                      </span>
                    </div>
                    <ShareBar value={row.current} max={Math.max(1, ...demoBrandIqData.location.cities.map((c) => Math.max(c.current, c.previous)))} color="bg-fuchsia-400" />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <CardEmpty message={isAllBrands(brandId) ? "No location data is available for the selected period yet." : "No location data for this brand and period yet."} />
          )
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-lg border p-4 space-y-2 min-w-0">
              <div className="text-sm font-medium">Countries</div>
              {countries.map((row) => (
                <div key={row.country} className="space-y-1">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium truncate">{row.country}</span>
                    <span className="flex items-center gap-2 text-muted-foreground">
                      <span>{row.current}</span>
                      <ChangeBadge change={row.change} />
                    </span>
                  </div>
                  <ShareBar value={row.current} max={maxCountries} color="bg-fuchsia-500" />
                </div>
              ))}
            </div>
            <div className="rounded-lg border p-4 space-y-2 min-w-0">
              <div className="text-sm font-medium">Cities</div>
              {cities.map((row) => (
                <div key={row.city} className="space-y-1">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium truncate">{row.city}</span>
                    <span className="flex items-center gap-2 text-muted-foreground">
                      <span>{row.current}</span>
                      <ChangeBadge change={row.change} />
                    </span>
                  </div>
                  <ShareBar value={row.current} max={maxCities} color="bg-fuchsia-400" />
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
