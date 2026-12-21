// Task #575 — Demo report content definitions.
//
// One shared place that describes, per report surface, what a "Demo Report"
// download contains: the report's real field/column names, a few realistic
// sample rows, and a short "what's possible" capabilities blurb. Both the
// server (PDF/CSV rendering) and the client (button labels) read from here.
// All values are fabricated sample data — no real subscriber data is used.

export interface DemoReportColumn {
  key: string;
  label: string;
  description: string;
}

export interface DemoReportDefinition {
  key: string;
  title: string;
  surface: string;
  description: string;
  capabilities: string[];
  columns: DemoReportColumn[];
  sampleRows: Array<Record<string, string | number>>;
}

export const DEMO_REPORT_WATERMARK = "SAMPLE DATA — DEMO REPORT — NOT REAL SUBSCRIBER DATA";

export const demoReportDefinitions: Record<string, DemoReportDefinition> = {
  "brandiq-executive-snapshot": {
    key: "brandiq-executive-snapshot",
    title: "Executive Business Snapshot",
    surface: "BrandIQ — Canned reports",
    description:
      "Month-over-month business KPIs per brand: MRR, churn, ARPU, CSAT, and NPS with trend and change notes.",
    capabilities: [
      "Filter by brand or view all brands combined",
      "Pick any rolling period (1h to 30d) or calendar month",
      "Schedule monthly delivery on any day of the month",
      "Save named variations with your own notes",
    ],
    columns: [
      { key: "brand", label: "Brand", description: "Brand the row aggregates" },
      { key: "mrr", label: "MRR (USD)", description: "Monthly recurring revenue" },
      { key: "mrrChange", label: "MRR change %", description: "Change vs prior period" },
      { key: "churnRate", label: "Churn rate %", description: "Cancellations + port-outs / active base" },
      { key: "arpu", label: "ARPU (USD)", description: "Average revenue per user" },
      { key: "csat", label: "CSAT", description: "Customer satisfaction (1-5)" },
      { key: "nps", label: "NPS", description: "Net promoter score (-100..100)" },
      { key: "note", label: "Change note", description: "Auto-generated trend note" },
    ],
    sampleRows: [
      { brand: "Aurora Mobile", mrr: 128450, mrrChange: 4.2, churnRate: 1.8, arpu: 31.4, csat: 4.5, nps: 52, note: "MRR up on premium plan mix" },
      { brand: "Nimbus Wireless", mrr: 86210, mrrChange: -1.1, churnRate: 2.6, arpu: 27.9, csat: 4.2, nps: 38, note: "Churn ticked up after promo end" },
      { brand: "Solstice Connect", mrr: 44980, mrrChange: 9.7, churnRate: 1.2, arpu: 24.6, csat: 4.7, nps: 61, note: "Strong gross adds from campaign" },
    ],
  },
  "brandiq-subscriber-behavior": {
    key: "brandiq-subscriber-behavior",
    title: "Subscriber Behavior Watchlist",
    surface: "BrandIQ — Canned reports",
    description:
      "Line growth, activation funnel, plan changes, device mix, and usage spikes by segment.",
    capabilities: [
      "Segment by brand, plan, or device type",
      "Compare current vs prior period automatically",
      "Flag segments with unusual usage spikes",
      "Schedule monthly or save as a named variation",
    ],
    columns: [
      { key: "segment", label: "Segment", description: "Subscriber segment" },
      { key: "activeLines", label: "Active lines", description: "Lines active at period end" },
      { key: "netAdds", label: "Net adds", description: "Gross adds minus churn" },
      { key: "activationRate", label: "Activation rate %", description: "Completed activations / started" },
      { key: "planChanges", label: "Plan changes", description: "Upgrades + downgrades in period" },
      { key: "avgDataGb", label: "Avg data (GB)", description: "Average data used per line" },
      { key: "spikeFlag", label: "Usage spike", description: "Yes when usage > 2x segment norm" },
    ],
    sampleRows: [
      { segment: "Unlimited 5G", activeLines: 4820, netAdds: 212, activationRate: 94.1, planChanges: 96, avgDataGb: 22.6, spikeFlag: "No" },
      { segment: "Prepaid 10GB", activeLines: 2114, netAdds: -34, activationRate: 88.7, planChanges: 41, avgDataGb: 8.9, spikeFlag: "Yes" },
      { segment: "IoT / Devices", activeLines: 1560, netAdds: 87, activationRate: 97.3, planChanges: 4, avgDataGb: 0.7, spikeFlag: "No" },
    ],
  },
  "brandiq-traffic-engagement": {
    key: "brandiq-traffic-engagement",
    title: "Traffic & Engagement Intelligence",
    surface: "BrandIQ — Canned reports",
    description:
      "App category usage, roaming, hotspot, and network activity patterns across brands.",
    capabilities: [
      "Break traffic down by app category and brand",
      "Compare weekday vs weekend behavior",
      "Track roaming and hotspot share over time",
      "Export for content-bundle and partnership planning",
    ],
    columns: [
      { key: "category", label: "App category", description: "Traffic category" },
      { key: "sharePct", label: "Traffic share %", description: "Share of total data traffic" },
      { key: "changePp", label: "Change (pp)", description: "Percentage-point change vs prior period" },
      { key: "weekendLift", label: "Weekend lift (pp)", description: "Weekend share minus weekday share" },
      { key: "roamingPct", label: "Roaming %", description: "Share of category traffic while roaming" },
      { key: "hotspotPct", label: "Hotspot %", description: "Share of category traffic via hotspot" },
    ],
    sampleRows: [
      { category: "Streaming", sharePct: 28.5, changePp: 4.3, weekendLift: 9.6, roamingPct: 3.1, hotspotPct: 12.4 },
      { category: "Social", sharePct: 21.3, changePp: 1.2, weekendLift: 1.7, roamingPct: 5.8, hotspotPct: 6.2 },
      { category: "Maps & Navigation", sharePct: 12.7, changePp: 1.9, weekendLift: 4.4, roamingPct: 11.3, hotspotPct: 2.1 },
    ],
  },
  "brandiq-financial-ops": {
    key: "brandiq-financial-ops",
    title: "Financial & Operational Health",
    surface: "BrandIQ — Canned reports",
    description:
      "Renewals, top-ups, provisioning success, inventory, and service issues that affect revenue.",
    capabilities: [
      "Track renewal and top-up conversion by brand",
      "Watch provisioning failure rates before they hit revenue",
      "Monitor eSIM inventory levels against forecast",
      "Correlate open service issues with at-risk MRR",
    ],
    columns: [
      { key: "brand", label: "Brand", description: "Brand the row aggregates" },
      { key: "renewalRate", label: "Renewal rate %", description: "Successful renewals / due" },
      { key: "topUps", label: "Top-ups", description: "Count of top-up purchases" },
      { key: "provisioningFailPct", label: "Provisioning fail %", description: "Failed provisioning attempts" },
      { key: "esimStock", label: "eSIM stock", description: "Unassigned eSIM profiles remaining" },
      { key: "openIssues", label: "Open service issues", description: "Unresolved tickets tagged service-impacting" },
      { key: "mrrAtRisk", label: "MRR at risk (USD)", description: "MRR tied to open issues" },
    ],
    sampleRows: [
      { brand: "Aurora Mobile", renewalRate: 96.2, topUps: 842, provisioningFailPct: 0.8, esimStock: 3200, openIssues: 3, mrrAtRisk: 1240 },
      { brand: "Nimbus Wireless", renewalRate: 91.5, topUps: 511, provisioningFailPct: 2.4, esimStock: 460, openIssues: 7, mrrAtRisk: 5320 },
      { brand: "Solstice Connect", renewalRate: 97.8, topUps: 233, provisioningFailPct: 0.3, esimStock: 5100, openIssues: 1, mrrAtRisk: 180 },
    ],
  },
  "brandiq-device-insights": {
    key: "brandiq-device-insights",
    title: "Device Insights",
    surface: "BrandIQ — Dynamic insights",
    description:
      "Device type mix, top models, network capability (5G/LTE), and SIM form factor with change vs the prior period.",
    capabilities: [
      "Filter by brand and rolling period (1h to 30d)",
      "Change columns compare against the equivalent prior window",
      "Spot 5G adoption and eSIM migration trends",
    ],
    columns: [
      { key: "dimension", label: "Dimension", description: "Device type / capability / SIM / model" },
      { key: "value", label: "Value", description: "The bucket being measured" },
      { key: "sharePct", label: "Share %", description: "Share of active subscribers or sessions" },
      { key: "changePp", label: "Change (pp)", description: "Change vs prior period" },
    ],
    sampleRows: [
      { dimension: "Device type", value: "iOS", sharePct: 56.2, changePp: 4.1 },
      { dimension: "Device type", value: "Android", sharePct: 41.3, changePp: -1.4 },
      { dimension: "Network capability", value: "5G", sharePct: 38.4, changePp: 8.7 },
      { dimension: "SIM mix", value: "eSIM", sharePct: 61.9, changePp: 7.8 },
      { dimension: "Top model", value: "Pixel 10", sharePct: 12.1, changePp: 12.4 },
    ],
  },
  "brandiq-app-usage": {
    key: "brandiq-app-usage",
    title: "Application Usage",
    surface: "BrandIQ — Dynamic insights",
    description:
      "App category share this period vs previous, weekday/weekend split, and iOS vs Android breakdown.",
    capabilities: [
      "Filter by brand and rolling period",
      "Weekday vs weekend split for scheduling content offers",
      "Device-type split shows where each category over-indexes",
    ],
    columns: [
      { key: "category", label: "Category", description: "App traffic category" },
      { key: "currentPct", label: "Current %", description: "Share this period" },
      { key: "previousPct", label: "Previous %", description: "Share prior period" },
      { key: "weekdayPct", label: "Weekday %", description: "Weekday share" },
      { key: "weekendPct", label: "Weekend %", description: "Weekend share" },
      { key: "iosPct", label: "iOS %", description: "Share of category traffic on iOS" },
      { key: "androidPct", label: "Android %", description: "Share of category traffic on Android" },
    ],
    sampleRows: [
      { category: "Streaming", currentPct: 28.5, previousPct: 24.2, weekdayPct: 24.1, weekendPct: 33.8, iosPct: 31.2, androidPct: 68.8 },
      { category: "Social", currentPct: 21.3, previousPct: 20.1, weekdayPct: 20.7, weekendPct: 22.4, iosPct: 47.5, androidPct: 52.5 },
      { category: "Maps", currentPct: 12.7, previousPct: 10.8, weekdayPct: 13.5, weekendPct: 10.9, iosPct: 44.0, androidPct: 56.0 },
    ],
  },
  "brandiq-top-apps": {
    key: "brandiq-top-apps",
    title: "Top Applications Over Time",
    surface: "BrandIQ — Dynamic insights",
    description:
      "The top 10 apps by traffic share with rank movement vs the prior period and per-bucket trend.",
    capabilities: [
      "Hourly buckets for short windows, daily for 7d/30d",
      "Rank-change flags (up/down/new/dropped)",
      "Trend column shows the share path across the window",
    ],
    columns: [
      { key: "rank", label: "Rank", description: "Current rank by traffic share" },
      { key: "app", label: "App", description: "Application name" },
      { key: "sharePct", label: "Share %", description: "Share of total traffic" },
      { key: "changePp", label: "Change (pp)", description: "Share change vs prior period" },
      { key: "prevRank", label: "Prev rank", description: "Rank in prior period" },
      { key: "trend", label: "Trend", description: "Per-bucket share values" },
    ],
    sampleRows: [
      { rank: 1, app: "YouTube", sharePct: 18.4, changePp: 2.1, prevRank: 1, trend: "12 > 15 > 18 > 19" },
      { rank: 2, app: "TikTok", sharePct: 15.2, changePp: 3.4, prevRank: 3, trend: "10 > 12 > 15 > 17" },
      { rank: 3, app: "Google Maps", sharePct: 11.3, changePp: 4.8, prevRank: 5, trend: "6 > 8 > 11 > 12" },
    ],
  },
  "brandiq-location-insights": {
    key: "brandiq-location-insights",
    title: "Location Insights",
    surface: "BrandIQ — Dynamic insights",
    description:
      "Country and city session breakdown from WNOC session data with change versus the prior period.",
    capabilities: [
      "Country and city grouping from network session data",
      "Compare growth across markets for expansion planning",
      "Filter by brand and rolling period",
    ],
    columns: [
      { key: "level", label: "Level", description: "Country or city" },
      { key: "place", label: "Place", description: "Location name" },
      { key: "currentSessions", label: "Current sessions", description: "Sessions this period" },
      { key: "previousSessions", label: "Previous sessions", description: "Sessions prior period" },
      { key: "changePct", label: "Change %", description: "Session growth vs prior period" },
    ],
    sampleRows: [
      { level: "Country", place: "US", currentSessions: 2480, previousSessions: 2310, changePct: 7.4 },
      { level: "Country", place: "CA", currentSessions: 214, previousSessions: 172, changePct: 24.4 },
      { level: "City", place: "New York", currentSessions: 612, previousSessions: 590, changePct: 3.7 },
      { level: "City", place: "Los Angeles", currentSessions: 488, previousSessions: 442, changePct: 10.4 },
    ],
  },
  "brandiq-adv-data-consumption-patterns": {
    key: "brandiq-adv-data-consumption-patterns",
    title: "Data Consumption Patterns",
    surface: "BrandIQ — Advanced network insights",
    description:
      "Daily/weekly aggregated volume, consistency, peak hours, session frequency & duration. Fully aggregated — no individual logs.",
    capabilities: [
      "Cohort-level daily and weekly aggregates only",
      "Peak-hour and consistency scoring per cohort",
      "No individual subscriber logs are ever exposed",
    ],
    columns: [
      { key: "cohort", label: "Cohort", description: "Aggregation cohort (plan/brand segment)" },
      { key: "period", label: "Period", description: "Day or ISO week" },
      { key: "totalGb", label: "Total data (GB)", description: "Aggregate data volume" },
      { key: "peakHour", label: "Peak hour", description: "Busiest hour of day (local)" },
      { key: "avgSessions", label: "Avg sessions/line", description: "Mean sessions per line" },
      { key: "avgSessionMin", label: "Avg session (min)", description: "Mean session duration" },
      { key: "consistency", label: "Consistency score", description: "0-100 day-to-day stability" },
    ],
    sampleRows: [
      { cohort: "Unlimited 5G", period: "2026-W29", totalGb: 48210, peakHour: "21:00", avgSessions: 46, avgSessionMin: 18.4, consistency: 87 },
      { cohort: "Prepaid 10GB", period: "2026-W29", totalGb: 9210, peakHour: "19:00", avgSessions: 31, avgSessionMin: 11.2, consistency: 74 },
      { cohort: "IoT / Devices", period: "2026-W29", totalGb: 640, peakHour: "03:00", avgSessions: 12, avgSessionMin: 2.1, consistency: 96 },
    ],
  },
  "brandiq-adv-network-stability-quality": {
    key: "brandiq-adv-network-stability-quality",
    title: "Network Stability & Quality",
    surface: "BrandIQ — Advanced network insights",
    description:
      "Aggregated signal strength trends, handover frequency, dropped connections, and latency patterns. Anonymized & aggregated per cohort.",
    capabilities: [
      "Signal, handover, drop, and latency KPIs per cohort",
      "Trends compared against the prior period",
      "Anonymized — no per-device identifiers",
    ],
    columns: [
      { key: "cohort", label: "Cohort", description: "Aggregation cohort" },
      { key: "avgRsrp", label: "Avg RSRP (dBm)", description: "Mean signal strength" },
      { key: "handoversPerHr", label: "Handovers/hr", description: "Mean cell handovers per active hour" },
      { key: "dropRatePct", label: "Drop rate %", description: "Sessions ended abnormally" },
      { key: "p50LatencyMs", label: "p50 latency (ms)", description: "Median round-trip latency" },
      { key: "p95LatencyMs", label: "p95 latency (ms)", description: "95th percentile latency" },
    ],
    sampleRows: [
      { cohort: "Urban - Northeast", avgRsrp: -92, handoversPerHr: 3.4, dropRatePct: 0.6, p50LatencyMs: 38, p95LatencyMs: 112 },
      { cohort: "Suburban - West", avgRsrp: -98, handoversPerHr: 2.1, dropRatePct: 0.9, p50LatencyMs: 44, p95LatencyMs: 138 },
      { cohort: "Rural - South", avgRsrp: -107, handoversPerHr: 1.2, dropRatePct: 2.3, p50LatencyMs: 61, p95LatencyMs: 204 },
    ],
  },
  "brandiq-adv-connectivity-uptime": {
    key: "brandiq-adv-connectivity-uptime",
    title: "Connectivity Uptime",
    surface: "BrandIQ — Advanced network insights",
    description:
      "Cohort-level percentage of time connected, roaming vs home network behavior, and service availability. Aggregated metrics only.",
    capabilities: [
      "Time-connected and availability KPIs per cohort",
      "Roaming vs home split for travel-heavy segments",
      "Aggregated metrics only — no per-line data",
    ],
    columns: [
      { key: "cohort", label: "Cohort", description: "Aggregation cohort" },
      { key: "uptimePct", label: "Time connected %", description: "Share of time with an active attach" },
      { key: "homePct", label: "Home network %", description: "Connected time on home network" },
      { key: "roamingPct", label: "Roaming %", description: "Connected time while roaming" },
      { key: "availabilityPct", label: "Service availability %", description: "Availability in covered areas" },
    ],
    sampleRows: [
      { cohort: "Unlimited 5G", uptimePct: 98.7, homePct: 96.2, roamingPct: 2.5, availabilityPct: 99.6 },
      { cohort: "Traveler plans", uptimePct: 96.1, homePct: 71.4, roamingPct: 24.7, availabilityPct: 99.1 },
      { cohort: "IoT / Devices", uptimePct: 99.8, homePct: 99.8, roamingPct: 0.0, availabilityPct: 99.9 },
    ],
  },
  "brandiq-adv-mobility-signals-aggregated": {
    key: "brandiq-adv-mobility-signals-aggregated",
    title: "Mobility Signals (Aggregated)",
    surface: "BrandIQ — Advanced network insights",
    description:
      "High-level movement patterns and location stability at cohort level only. Highly aggregated — no precise location data.",
    capabilities: [
      "Cohort-level movement and stability indexes",
      "Commute vs weekend vs travel pattern shares",
      "No precise or individual location data",
    ],
    columns: [
      { key: "cohort", label: "Cohort", description: "Aggregation cohort" },
      { key: "stabilityIdx", label: "Location stability", description: "0-100; higher = more time in home area" },
      { key: "commutePct", label: "Commute pattern %", description: "Lines showing a regular commute" },
      { key: "weekendPct", label: "Weekend-mobile %", description: "Lines mobile mainly on weekends" },
      { key: "travelPct", label: "Travel pattern %", description: "Lines with multi-market movement" },
    ],
    sampleRows: [
      { cohort: "Unlimited 5G", stabilityIdx: 78, commutePct: 54.2, weekendPct: 28.1, travelPct: 8.9 },
      { cohort: "Prepaid 10GB", stabilityIdx: 84, commutePct: 41.6, weekendPct: 22.4, travelPct: 4.2 },
      { cohort: "Traveler plans", stabilityIdx: 52, commutePct: 18.3, weekendPct: 19.7, travelPct: 46.8 },
    ],
  },
  "brandiq-adv-network-breadth": {
    key: "brandiq-adv-network-breadth",
    title: "Network Breadth",
    surface: "BrandIQ — Advanced network insights",
    description:
      "Total number of unique phone numbers interacted with monthly, aggregated. Fully aggregated cohort-level metric.",
    capabilities: [
      "Monthly unique-contact breadth per cohort",
      "Trend vs prior month",
      "Fully aggregated — no individual call logs",
    ],
    columns: [
      { key: "cohort", label: "Cohort", description: "Aggregation cohort" },
      { key: "month", label: "Month", description: "Report month (YYYY-MM)" },
      { key: "avgUniqueContacts", label: "Avg unique contacts", description: "Mean unique numbers interacted with" },
      { key: "medianUniqueContacts", label: "Median unique contacts", description: "Median unique numbers" },
      { key: "changePct", label: "Change %", description: "Change vs prior month" },
    ],
    sampleRows: [
      { cohort: "Unlimited 5G", month: "2026-06", avgUniqueContacts: 42, medianUniqueContacts: 31, changePct: 2.4 },
      { cohort: "Prepaid 10GB", month: "2026-06", avgUniqueContacts: 27, medianUniqueContacts: 19, changePct: -1.1 },
      { cohort: "Family plans", month: "2026-06", avgUniqueContacts: 36, medianUniqueContacts: 28, changePct: 0.8 },
    ],
  },
  "brandiq-adv-inbound-outbound-ratio": {
    key: "brandiq-adv-inbound-outbound-ratio",
    title: "Inbound-to-Outbound Ratio",
    surface: "BrandIQ — Advanced network insights",
    description:
      "Ratio of calls received vs calls made, aggregated at cohort level. Fully aggregated — no individual call logs.",
    capabilities: [
      "Inbound/outbound call ratio per cohort",
      "Voice-minute split alongside the ratio",
      "Fully aggregated — no individual call logs",
    ],
    columns: [
      { key: "cohort", label: "Cohort", description: "Aggregation cohort" },
      { key: "inboundCalls", label: "Inbound calls", description: "Aggregate calls received" },
      { key: "outboundCalls", label: "Outbound calls", description: "Aggregate calls made" },
      { key: "ratio", label: "In:Out ratio", description: "Inbound divided by outbound" },
      { key: "avgCallMin", label: "Avg call (min)", description: "Mean call duration" },
    ],
    sampleRows: [
      { cohort: "Unlimited 5G", inboundCalls: 18240, outboundCalls: 16110, ratio: 1.13, avgCallMin: 4.2 },
      { cohort: "Prepaid 10GB", inboundCalls: 6120, outboundCalls: 7480, ratio: 0.82, avgCallMin: 3.1 },
      { cohort: "Business lines", inboundCalls: 9840, outboundCalls: 14210, ratio: 0.69, avgCallMin: 5.6 },
    ],
  },
  "bi-subscriber-revenue-monthly": {
    key: "bi-subscriber-revenue-monthly",
    title: "Subscribers & Revenues — Monthly Report",
    surface: "Business Intelligence — Reports",
    description:
      "Persisted month-end snapshots: gross adds, churn (cancellations + port-outs), net adds, ending active base, MRR, and ARPU.",
    capabilities: [
      "One snapshot per month per brand (plus all-brands rollup)",
      "Snapshots persist so history survives data changes",
      "Churn split into cancellations vs port-outs",
    ],
    columns: [
      { key: "month", label: "Month", description: "Report month (YYYY-MM)" },
      { key: "brand", label: "Brand", description: "Brand or All brands" },
      { key: "grossAdds", label: "Gross adds", description: "New activations in month" },
      { key: "cancellations", label: "Cancellations", description: "Voluntary + involuntary cancels" },
      { key: "portOuts", label: "Port-outs", description: "Numbers ported to other carriers" },
      { key: "netAdds", label: "Net adds", description: "Gross adds minus churn" },
      { key: "endingActive", label: "Active (EOM)", description: "Active base at month end" },
      { key: "churnRatePct", label: "Churn rate %", description: "Churn / starting active base" },
      { key: "mrr", label: "MRR (USD)", description: "Monthly recurring revenue" },
      { key: "arpu", label: "ARPU (USD)", description: "Average revenue per user" },
    ],
    sampleRows: [
      { month: "2026-06", brand: "All brands", grossAdds: 412, cancellations: 96, portOuts: 21, netAdds: 295, endingActive: 8642, churnRatePct: 1.4, mrr: 259610, arpu: 30.04 },
      { month: "2026-06", brand: "Aurora Mobile", grossAdds: 233, cancellations: 41, portOuts: 8, netAdds: 184, endingActive: 4102, churnRatePct: 1.2, mrr: 128450, arpu: 31.32 },
      { month: "2026-05", brand: "All brands", grossAdds: 388, cancellations: 121, portOuts: 30, netAdds: 237, endingActive: 8347, churnRatePct: 1.8, mrr: 248900, arpu: 29.82 },
    ],
  },
  "cdr-export": {
    key: "cdr-export",
    title: "CDR Export",
    surface: "CDR Explorer & Revenue Assurance",
    description:
      "Call detail records across voice, SMS, and data with rating and invoicing status. CPNI-sensitive identifiers are masked unless CPNI is acknowledged.",
    capabilities: [
      "Filter by MSISDN, type, status, brand, and date range",
      "Sync CSV export up to 50k rows; larger exports queue asynchronously",
      "MSISDN/IMSI/IMEI/ICCID masked without CPNI acknowledgement",
    ],
    columns: [
      { key: "occurredAt", label: "Occurred at", description: "Event timestamp (UTC)" },
      { key: "cdrType", label: "Type", description: "voice / sms / data" },
      { key: "direction", label: "Direction", description: "inbound / outbound" },
      { key: "msisdn", label: "MSISDN", description: "Subscriber number (masked without CPNI ack)" },
      { key: "bPartyMsisdn", label: "B-party", description: "Other party (masked without CPNI ack)" },
      { key: "durationSeconds", label: "Duration (s)", description: "Call/session duration" },
      { key: "brandId", label: "Brand", description: "Owning brand" },
      { key: "ratedAmount", label: "Rated (USD)", description: "Amount rated by charging" },
      { key: "invoicedAmount", label: "Invoiced (USD)", description: "Amount actually invoiced" },
      { key: "status", label: "Status", description: "rated / unrated / suspect / failed" },
    ],
    sampleRows: [
      { occurredAt: "2026-07-18T14:22:31Z", cdrType: "voice", direction: "outbound", msisdn: "•••4821", bPartyMsisdn: "•••9034", durationSeconds: 312, brandId: "aurora", ratedAmount: 0.12, invoicedAmount: 0.12, status: "rated" },
      { occurredAt: "2026-07-18T14:25:02Z", cdrType: "data", direction: "outbound", msisdn: "•••7710", bPartyMsisdn: "", durationSeconds: 1840, brandId: "nimbus", ratedAmount: 0.34, invoicedAmount: 0.0, status: "unrated" },
      { occurredAt: "2026-07-18T14:26:44Z", cdrType: "sms", direction: "inbound", msisdn: "•••1287", bPartyMsisdn: "•••5560", durationSeconds: 0, brandId: "aurora", ratedAmount: 0.01, invoicedAmount: 0.01, status: "rated" },
    ],
  },
  "coverage-reporting": {
    key: "coverage-reporting",
    title: "Coverage Reporting",
    surface: "Coverage — Reporting tab",
    description:
      "Per-brand exclusion-zone reporting: active exclusions, session rejections over a range, affected devices, and the top rejected identifiers.",
    capabilities: [
      "Per-brand scope with 24h / 7d / 30d ranges",
      "Category split across Brand-Excluded, No Coverage, Temporary Outage",
      "Top rejected RAN identifiers with rejection counts",
    ],
    columns: [
      { key: "metric", label: "Metric / identifier", description: "KPI name or rejected identifier" },
      { key: "kind", label: "Kind", description: "kpi / category / identifier" },
      { key: "category", label: "Category", description: "Exclusion category (where applicable)" },
      { key: "value", label: "Value", description: "Count or rejections in range" },
    ],
    sampleRows: [
      { metric: "Active exclusions", kind: "kpi", category: "", value: 42 },
      { metric: "Rejections (7d)", kind: "kpi", category: "", value: 1893 },
      { metric: "Affected devices (7d)", kind: "kpi", category: "", value: 317 },
      { metric: "Brand-Excluded", kind: "category", category: "brand_excluded", value: 25 },
      { metric: "Cell 310-260-88412", kind: "identifier", category: "no_coverage", value: 604 },
    ],
  },
};

export type DemoReportKey = keyof typeof demoReportDefinitions;

export function getDemoReportDefinition(key: string): DemoReportDefinition | undefined {
  return demoReportDefinitions[key];
}
