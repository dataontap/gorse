import { brandIqReportCatalogue } from "@shared/report-registry";

export interface MetricDefinition {
  title: string;
  definition: string;
  source: string;
  demoSource?: string;
  recency: string;
}

const LIVE_30S = "Recomputed on every page load for the selected time range; auto-refreshes every 30 seconds while LIVE is on.";
const ON_LOAD = "Fetched fresh on every page load or tab visit.";

function aniDemoMetric(title: string, definition: string, pipeline: string, opts?: { preview?: boolean }): MetricDefinition {
  return {
    title,
    definition,
    source: opts?.preview
      ? `Planned next-generation BrandIQ AI/ML pipeline (${pipeline}). Not yet built.`
      : `Planned BrandIQ ${pipeline}. Not yet connected.`,
    demoSource: opts?.preview
      ? "Demo/sample data — a preview of the future predictive capability, no real model output."
      : "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  };
}

export const METRIC_DEFINITIONS: Record<string, MetricDefinition> = {
  // ---- Business KPIs (Admin Dashboard) ----
  "growth-first-day-attaches": {
    title: "First-Day Attaches",
    definition: "Users whose first activated network line (current environment, non-archived, status ACTIVATED) was created inside the selected window — \"1st day on the network\". Uses the earliest qualifying line per user as the attach proxy.",
    source: "Computed from line-activation records in the platform database (/api/admin/growth-kpis).",
    demoSource: "Sample demo data until real subscriber activity exists (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "growth-invitations": {
    title: "Invitations",
    definition: "Invitations sent in the selected window, how many of those have been accepted (cohort conversion), and the resulting acceptance rate — accepted ÷ sent for the same cohort, so it never exceeds 100%.",
    source: "Computed from the invites table in the platform database (/api/admin/growth-kpis).",
    demoSource: "Sample demo data until real invitations exist (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "growth-roles": {
    title: "Roles",
    definition: "Current user counts per role and how many users of each role were added in the selected window (based on account creation dates).",
    source: "Computed from the users table in the platform database (/api/admin/growth-kpis).",
    demoSource: "Sample demo data until real users exist (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-mrr": {
    title: "MRR (Monthly Recurring Revenue)",
    definition: "Monthly recurring revenue from all active subscriptions right now. Booster and one-time plans are excluded.",
    source: "Computed from active subscriptions and plan prices in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live billing feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-churn": {
    title: "Churn",
    definition: "Subscriptions cancelled during the selected window. The rate is cancellations divided by active subscriptions at the start of the window.",
    source: "Computed from subscription cancellation records in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live billing feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-plan-changes": {
    title: "Rate Plan Changes",
    definition: "Plan upgrades and downgrades made in the selected window. Net = upgrades minus downgrades.",
    source: "Computed from plan-change events in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live billing feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-arpu": {
    title: "ARPU (Average Revenue Per User)",
    definition: "Successful payment revenue in the window divided by the number of active subscribers.",
    source: "Computed from successful payment records and active subscriber counts in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live billing feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-csat": {
    title: "CSAT (Customer Satisfaction)",
    definition: "Average customer satisfaction score (1–5 scale, normalized to 0–100) across survey responses received in the window.",
    source: "Computed from customer survey responses stored in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live survey feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-nps": {
    title: "NPS (Net Promoter Score)",
    definition: "Percentage of promoters minus percentage of detractors across survey responses in the window. Ranges from −100 to +100.",
    source: "Computed from customer survey responses stored in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live survey feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-gross-additions": {
    title: "Gross Additions",
    definition: "New subscriptions activated in the selected window, before subtracting churn.",
    source: "Computed from subscription activation records in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live billing feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-sales-churn": {
    title: "Churn (Sales)",
    definition: "Count of subscriptions cancelled in the selected window. Fewer is better.",
    source: "Computed from subscription cancellation records in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live billing feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-net-additions": {
    title: "Net Additions",
    definition: "Net subscriber growth in the window: gross additions minus churn.",
    source: "Computed from subscription activation and cancellation records in the platform database (/api/admin/business-kpis).",
    demoSource: "Sample demo data until live billing feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },
  "business-arpu-trend": {
    title: "ARPU Trend",
    definition: "Average revenue per user plotted across time buckets within the selected window.",
    source: "Computed from payment and subscriber history in the platform database (/api/admin/business-kpis series).",
    demoSource: "Sample demo data until live billing feeds are connected (Demo data badge shown).",
    recency: LIVE_30S,
  },

  // ---- Agent Action KPIs (Admin Dashboard) ----
  "agent-action-kpis": {
    title: "Agent Action KPIs",
    definition: "Volume, approval rate, and outcomes of AI-assistant actions executed by agents and admins on the platform.",
    source: "Real records from the agent action audit log in the platform database (/api/agent-actions/kpis).",
    recency: ON_LOAD,
  },

  // ---- Tax Analytics (Admin Dashboard) ----
  "tax-analytics": {
    title: "Tax Estimation Analytics",
    definition: "Summary of telecom tax estimations run on the platform: total estimations, average effective rate, and totals by jurisdiction.",
    source: "Real tax estimation records saved in the platform database (/api/tax/estimations). Data appears after estimations are run in the Tax Estimator.",
    recency: ON_LOAD,
  },
  "tax-heatmap": {
    title: "Tax Rate Heat Map",
    definition: "Average estimated effective tax rate by state/jurisdiction, shaded from lowest to highest.",
    source: "Aggregated from saved tax estimation records in the platform database (/api/tax/estimations).",
    recency: ON_LOAD,
  },
  "tax-states-covered": {
    title: "States with Data",
    definition: "Number of distinct states that have at least one stored tax estimation matching the current filters.",
    source: "Counted from saved tax estimation records in the platform database (/api/tax/estimations).",
    recency: ON_LOAD,
  },
  "tax-templates-evaluated": {
    title: "Templates Evaluated",
    definition: "Number of distinct service templates represented in the filtered tax estimations.",
    source: "Counted from saved tax estimation records in the platform database (/api/tax/estimations).",
    recency: ON_LOAD,
  },
  "tax-lowest-state": {
    title: "Lowest Rate / Value",
    definition: "State with the lowest average effective tax rate (or dollar value) among the filtered estimations.",
    source: "Aggregated from saved tax estimation records in the platform database (/api/tax/estimations).",
    recency: ON_LOAD,
  },
  "tax-highest-state": {
    title: "Highest Rate / Value",
    definition: "State with the highest average effective tax rate (or dollar value) among the filtered estimations.",
    source: "Aggregated from saved tax estimation records in the platform database (/api/tax/estimations).",
    recency: ON_LOAD,
  },
  "tax-state-chart": {
    title: "State Tax Comparison Chart",
    definition: "Bar chart comparing the average effective tax rate (or dollar value) across states.",
    source: "Aggregated from saved tax estimation records in the platform database (/api/tax/estimations).",
    recency: ON_LOAD,
  },

  // ---- WNOC API Health tab ----
  "wnoc-support-status": {
    title: "Support Status",
    definition: "Count of currently unresolved support tickets requiring attention.",
    source: "Real support ticket records from the platform CRM database (/api/crm/tickets/stats).",
    recency: LIVE_30S,
  },
  "wnoc-sla-compliance": {
    title: "SLA Compliance",
    definition: "Percentage of tickets resolved within their assigned SLA time window.",
    source: "Real support ticket records from the platform CRM database (/api/crm/tickets/stats).",
    recency: LIVE_30S,
  },
  "wnoc-total-calls": {
    title: "Total API Calls",
    definition: "Total number of API requests processed in the selected time window.",
    source: "Real API call logs recorded by the platform for every request (/api/wnoc/api-health).",
    recency: LIVE_30S,
  },
  "wnoc-success-rate": {
    title: "Success Rate",
    definition: "Percentage of API calls that returned a successful (2xx) response.",
    source: "Computed from real API call logs recorded by the platform (/api/wnoc/api-health).",
    recency: LIVE_30S,
  },
  "wnoc-total-errors": {
    title: "Total Errors",
    definition: "Number of API calls that returned error responses (4xx/5xx status codes).",
    source: "Computed from real API call logs recorded by the platform (/api/wnoc/api-health).",
    recency: LIVE_30S,
  },
  "wnoc-avg-response": {
    title: "Avg Response Time",
    definition: "Mean time taken to process and respond to API requests in the selected window.",
    source: "Computed from real API call logs recorded by the platform (/api/wnoc/api-health).",
    recency: LIVE_30S,
  },
  "wnoc-top-errors": {
    title: "Top 10 Errors",
    definition: "The most frequent API error types and messages in the selected time range, ranked by occurrence count.",
    source: "Real API call logs recorded by the platform (/api/wnoc/top-errors).",
    recency: LIVE_30S,
  },
  "wnoc-geo-distribution": {
    title: "Geographic Distribution",
    definition: "API call volume grouped by the caller's city and country, with success and error counts.",
    source: "Real API call logs with IP-based geolocation recorded by the platform (/api/wnoc/api-calls-by-location).",
    recency: LIVE_30S,
  },
  "wnoc-top-users": {
    title: "Top Users by API Calls",
    definition: "The most active users ranked by number of API calls in the selected time range.",
    source: "Real API call logs attributed to signed-in users (/api/wnoc/api-call-insights).",
    recency: LIVE_30S,
  },

  // ---- Admin Dashboard WNOC snapshot ----
  "admin-avg-latency": {
    title: "Avg Latency",
    definition: "Average network latency measured across recorded network sessions in the selected window.",
    source: "Computed from real network session records in the platform database (/api/wnoc/network-type-insights).",
    recency: "Covers the selected time range; refreshed on page load.",
  },
  "admin-active-users": {
    title: "Active Users",
    definition: "Number of distinct users with API activity in the selected time window.",
    source: "Real API call logs attributed to signed-in users (/api/wnoc/api-call-insights).",
    recency: "Covers the selected time range; refreshed on page load.",
  },
  "admin-api-usage": {
    title: "API Usage",
    definition: "Breakdown of API activity by country, city, ISP, user, and network type for the selected window.",
    source: "Real API call logs with IP-based geolocation recorded by the platform (/api/wnoc/* insights endpoints).",
    recency: "Covers the selected time range; refreshed on page load.",
  },

  // ---- WNOC User Health tab ----
  "wnoc-users-by-country": {
    title: "Users by Country",
    definition: "Distribution of users by the country of their last known connection.",
    source: "Real user activity logs with IP-based geolocation stored in the platform database.",
    recency: LIVE_30S,
  },
  "wnoc-users-by-isp": {
    title: "Users by ISP",
    definition: "Distribution of users by the internet service provider of their last known connection.",
    source: "Real user activity logs with IP-based ISP lookup stored in the platform database.",
    recency: LIVE_30S,
  },
  "wnoc-user-connections": {
    title: "User Connection Details",
    definition: "Last known ISP, location, and IP address recorded for each user.",
    source: "Real user activity logs stored in the platform database.",
    recency: LIVE_30S,
  },
  "wnoc-user-activity": {
    title: "User Activity Logs",
    definition: "Recent user actions on the platform with ISP and location tracking.",
    source: "Real user activity logs recorded by the platform for every tracked action (/api/wnoc/user-activity).",
    recency: LIVE_30S,
  },

  // ---- WNOC World Monitor tab ----
  "wnoc-world-monitor": {
    title: "Global Cloud Infrastructure Status",
    definition: "Operational status of major cloud providers, correlated from public provider status APIs.",
    source: "Live public status APIs from cloud providers where reachable; providers marked \"Simulated\" fall back to synthesized status when no live feed is available (/api/wnoc/intelligence/world-monitor).",
    recency: "Refreshes automatically every 30 seconds; results are cached server-side for 60 seconds.",
  },
  "wnoc-operational-intelligence": {
    title: "Operational Intelligence",
    definition: "Automatic summary of overall provider health, live feed coverage, and potential impact derived from the World Monitor data.",
    source: "Derived in the browser from the same World Monitor feed shown on the left (mix of live and simulated provider statuses).",
    recency: "Updates whenever the World Monitor data refreshes (every 30 seconds).",
  },

  // ---- WNOC Benchmarks tab ----
  "benchmark-overall-score": {
    title: "Overall Score",
    definition: "Composite 0–100 score comparing your current network speed, latency, and availability against industry averages.",
    source: "Computed from real network session records in the platform database, compared against static industry benchmark targets (/api/wnoc/performance-benchmarks).",
    recency: LIVE_30S,
  },
  "benchmark-network-types": {
    title: "Network Types",
    definition: "Number of distinct network technologies (e.g., 5G, LTE, WiFi) with enough session data to be benchmarked.",
    source: "Real network session records in the platform database (/api/wnoc/performance-benchmarks).",
    recency: LIVE_30S,
  },
  "benchmark-total-sessions": {
    title: "Total Sessions",
    definition: "Total number of network sessions recorded in the selected period across all network types.",
    source: "Real network session records in the platform database (/api/wnoc/performance-benchmarks).",
    recency: LIVE_30S,
  },
  "benchmark-availability": {
    title: "Avg Availability",
    definition: "Average percentage of time the network was operational and accepting connections, across all network types.",
    source: "Computed from real network session records in the platform database (/api/wnoc/performance-benchmarks).",
    recency: LIVE_30S,
  },
  "benchmark-comparison": {
    title: "Performance vs. Industry Benchmarks",
    definition: "Side-by-side comparison of current network performance against your 90-day historical average and static industry benchmark targets.",
    source: "Current and historical values come from real network session records; industry benchmark targets are fixed reference values, not live data.",
    recency: "Current values cover the selected time range (auto-refresh every 30s while LIVE); historical values cover the past 90 days.",
  },
  "benchmark-reference": {
    title: "Industry Benchmark Reference",
    definition: "Standard performance targets by network technology used as the comparison baseline.",
    source: "Fixed reference values curated in the app (the Satellite row comes from the same mock dataset as the Satellite panels) — not a live feed.",
    recency: "Static reference values; they only change with an app update.",
  },

  // ---- Network Overview (Admin Dashboard + WNOC Network tab) ----
  "network-incidents": {
    title: "Incident Reports",
    definition: "Network incidents with severity, status, affected region, carrier, and user impact.",
    source: "Real incidents ingested from connected network monitoring feeds via MCP (/api/wnoc/network-incidents).",
    demoSource: "Demo incidents synthesized for preview because no real monitoring feed has reported incidents yet (Demo badge shown).",
    recency: LIVE_30S,
  },
  "network-users-by-region": {
    title: "Active Users by Region",
    definition: "Geographic distribution of currently connected users.",
    source: "Real user telemetry ingested from connected feeds via MCP (/api/wnoc/active-users).",
    demoSource: "Demo distribution synthesized for preview until user telemetry feeds are connected (Demo badge shown).",
    recency: LIVE_30S,
  },
  "network-users-over-time": {
    title: "Active Users Over Time",
    definition: "Trend of connected user counts across the selected time range.",
    source: "Real user telemetry ingested from connected feeds via MCP (/api/wnoc/active-users).",
    demoSource: "Demo trend synthesized for preview until user telemetry feeds are connected (Demo badge shown).",
    recency: LIVE_30S,
  },
  "network-connection-type": {
    title: "Connection Type",
    definition: "Share of active users by connection technology (5G, 4G LTE, WiFi, 3G).",
    source: "Real user telemetry ingested from connected feeds via MCP (/api/wnoc/active-users).",
    demoSource: "Demo breakdown synthesized for preview until user telemetry feeds are connected (Demo badge shown).",
    recency: LIVE_30S,
  },
  "network-device-breakdown": {
    title: "Device Breakdown",
    definition: "Share of active users by device model.",
    source: "Real user telemetry ingested from connected feeds via MCP (/api/wnoc/active-users).",
    demoSource: "Demo breakdown synthesized for preview until user telemetry feeds are connected (Demo badge shown).",
    recency: LIVE_30S,
  },
  "network-os-distribution": {
    title: "OS Distribution",
    definition: "Share of active users by operating system.",
    source: "Real user telemetry ingested from connected feeds via MCP (/api/wnoc/active-users).",
    demoSource: "Demo breakdown synthesized for preview until user telemetry feeds are connected (Demo badge shown).",
    recency: LIVE_30S,
  },
  "network-region-performance": {
    title: "Network Performance by Region",
    definition: "Latency, packet loss, uptime, and signal quality measured per region.",
    source: "Real regional measurements ingested from connected monitoring feeds via MCP (/api/wnoc/location-insights).",
    demoSource: "Demo measurements synthesized for preview until monitoring feeds are connected (Demo badge shown).",
    recency: LIVE_30S,
  },

  // ---- Support KPIs (WNOC Support tab) ----
  "support-total-tickets": {
    title: "Total Tickets",
    definition: "All support tickets ever created, with counts for the last 7 and 30 days.",
    source: "Real support ticket records from the platform CRM database (/api/crm/tickets/stats).",
    recency: ON_LOAD,
  },
  "support-eligible-customers": {
    title: "Eligible Customers",
    definition: "Distinct eligible platform customers in the authorized scope. Multi-line customers and overlapping frozen cohorts are deduplicated; synthetic migration members are excluded.",
    source: "Aggregate-only scoped support projection (/api/crm/support-kpis).",
    recency: LIVE_30S,
  },
  "support-customers-affected": {
    title: "Customers with Tickets",
    definition: "Distinct eligible customers with at least one ticket in the selected UTC window. Affected customer incidence is this count divided by the full eligible customer population.",
    source: "Aggregate-only scoped support projection (/api/crm/support-kpis).",
    recency: LIVE_30S,
  },
  "support-tickets-per-100": {
    title: "Tickets per 100 Customers",
    definition: "Ticket events in the selected UTC window divided by eligible customers and multiplied by 100. This is ticket frequency, not affected-customer incidence, and may exceed 100.",
    source: "Aggregate-only scoped support projection (/api/crm/support-kpis).",
    recency: LIVE_30S,
  },
  "support-repeat-customers": {
    title: "Repeat-Contact Customers",
    definition: "Distinct eligible customers with more than one ticket in the selected UTC window.",
    source: "Aggregate-only scoped support projection (/api/crm/support-kpis).",
    recency: LIVE_30S,
  },
  "support-resolution-sla": {
    title: "Resolution and SLA",
    definition: "Resolution rate is resolved tickets divided by ticket events. SLA rate is SLA-met tickets divided only by SLA-eligible tickets; unavailable is shown when its denominator is zero or incomplete.",
    source: "Aggregate-only scoped support projection (/api/crm/support-kpis).",
    recency: LIVE_30S,
  },
  "support-active-tickets": {
    title: "Active Tickets",
    definition: "Tickets currently open, in progress, or waiting on the customer.",
    source: "Real support ticket records from the platform CRM database (/api/crm/tickets/stats).",
    recency: ON_LOAD,
  },
  "support-avg-resolution": {
    title: "Avg Resolution",
    definition: "Average hours from ticket creation to resolution, plus the overall resolution rate.",
    source: "Computed from real support ticket records in the platform CRM database (/api/crm/tickets/stats).",
    recency: ON_LOAD,
  },
  "support-sla-compliance": {
    title: "SLA Compliance",
    definition: "Percentage of tickets resolved within their assigned SLA window, with the number breached.",
    source: "Computed from real support ticket records in the platform CRM database (/api/crm/tickets/stats).",
    recency: ON_LOAD,
  },
  "support-by-priority": {
    title: "Tickets by Priority",
    definition: "Distribution of all tickets across urgent, high, medium, and low priority.",
    source: "Real support ticket records from the platform CRM database (/api/crm/tickets/stats).",
    recency: ON_LOAD,
  },
  "support-by-status": {
    title: "Tickets by Status",
    definition: "Distribution of all tickets across open, in progress, waiting, resolved, and closed states.",
    source: "Real support ticket records from the platform CRM database (/api/crm/tickets/stats).",
    recency: ON_LOAD,
  },
  "support-by-category": {
    title: "Tickets by Category",
    definition: "Count of tickets grouped by support category.",
    source: "Real support ticket records from the platform CRM database (/api/crm/tickets/stats).",
    recency: ON_LOAD,
  },

  // ---- Satellite (mock everywhere) ----
  "satellite-benchmark": {
    title: "Satellite Benchmark",
    definition: "Satellite network performance (speed, latency, availability) compared against direct-to-device satellite industry targets.",
    source: "Mock data — a static sample dataset pending the satellite reporting API. Not a live feed.",
    recency: "Static sample values; they only change with an app update.",
  },
  "satellite-usage": {
    title: "Satellite Usage",
    definition: "Share of connection time and data carried over satellite versus terrestrial networks, plus session counts and data volume.",
    source: "Mock data — a static sample dataset pending the satellite reporting API. Not a live feed.",
    recency: "Static sample values; they only change with an app update.",
  },
  "satellite-share-time": {
    title: "Share of Time",
    definition: "Percentage of total connection time served over satellite instead of terrestrial access (4G, 5G, WiFi).",
    source: "Mock data — a static sample dataset pending the satellite reporting API. Not a live feed.",
    recency: "Static sample values; they only change with an app update.",
  },
  "satellite-share-data": {
    title: "Share of Data",
    definition: "Percentage of total data volume carried over satellite instead of terrestrial access (4G, 5G, WiFi).",
    source: "Mock data — a static sample dataset pending the satellite reporting API. Not a live feed.",
    recency: "Static sample values; they only change with an app update.",
  },
  "satellite-sessions": {
    title: "SAT Sessions",
    definition: "Total number of user sessions carried over the satellite fleet, including any satellites launched in this simulation session.",
    source: "Mock data — static sample totals plus simulated traffic from satellites you launch on the map. Pending the satellite reporting API.",
    recency: "Static baseline; simulated satellites update every few seconds while the page is open.",
  },
  "satellite-data": {
    title: "SAT Data",
    definition: "Total data volume (GB) carried over the satellite fleet, derived from sessions at an average data-per-session rate.",
    source: "Mock data — static sample totals plus simulated traffic from satellites you launch on the map. Pending the satellite reporting API.",
    recency: "Static baseline; simulated satellites update every few seconds while the page is open.",
  },

  // ---- Core Observability (WNOC Network tab) ----
  "obs-overview": {
    title: "Network Core Observability",
    definition: "Layered health view of the network core: global, country, POP, service, node, and protocol layers with drill-down.",
    source: "GET /api/wnoc/core-observability — the global layer aggregates real platform telemetry; deeper layers are seeded synthesis designed to be swapped for live core feeds.",
    demoSource: "No real network session telemetry in the selected window/scope — all layers, including Global, are currently seeded synthesis (/api/wnoc/core-observability).",
    recency: LIVE_30S,
  },
  "obs-layers": {
    title: "Observability Layers",
    definition: "Health rollups per network layer, from global down to individual protocols.",
    source: "Global layer aggregates real platform telemetry; country/POP/service/node/protocol layers are seeded synthesis until live core feeds are connected.",
    demoSource: "No real network session telemetry in the selected window/scope — every layer, including Global, is currently seeded synthesis.",
    recency: LIVE_30S,
  },
  "obs-matrix": {
    title: "Node-to-Protocol Health Matrix",
    definition: "Grid of health status for each core node and protocol combination.",
    source: "Seeded synthesis modeled on core network topology — swap-ready for live core feeds (/api/wnoc/core-observability).",
    recency: LIVE_30S,
  },
  "obs-rca": {
    title: "Root Cause Analysis",
    definition: "Trend of key core metrics with markers suggesting likely root causes of degradations.",
    source: "Seeded synthesis with AI-style hints — swap-ready for live core feeds (/api/wnoc/core-observability).",
    recency: LIVE_30S,
  },
  "obs-capacity": {
    title: "Capacity Forecast",
    definition: "Projected capacity utilization versus baseline for core network elements.",
    source: "Seeded synthesis — swap-ready for live core feeds (/api/wnoc/core-observability).",
    recency: LIVE_30S,
  },
  "obs-synthesis": {
    title: "AI Synthesis Engine",
    definition: "Machine-generated narrative summary of core network health, notable events, and recommended focus areas.",
    source: "Generated from the observability dataset above (global layer real, deeper layers seeded synthesis) (/api/wnoc/core-observability).",
    demoSource: "Generated from a fully synthesised observability dataset — no real telemetry in the selected window/scope (/api/wnoc/core-observability).",
    recency: LIVE_30S,
  },

  // ---- WNOC Intelligence tab ----
  "intel-kpi-health-score": {
    title: "Health Score (Summary)",
    definition: "Headline composite 0–100 network health score with its current trend direction.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/health-score).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-kpi-anomalies": {
    title: "Active Anomalies",
    definition: "Count of currently active network anomalies, with how many are critical and the average time to detect.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/anomalies).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-kpi-threat-level": {
    title: "Threat Level",
    definition: "Current overall security threat level, with active and recently mitigated threat counts.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/threats).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-kpi-capacity-risk": {
    title: "Capacity Risk",
    definition: "Number of regions at risk of capacity exhaustion, with the projected monthly growth rate.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/capacity-forecast).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-health-score": {
    title: "Network Health Score",
    definition: "Composite 0–100 score summarizing overall network health from the intelligence pipeline.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/health-score).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-anomalies": {
    title: "Anomaly Detection",
    definition: "Unusual patterns detected in network metrics, with severity and affected components.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/anomalies).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-capacity": {
    title: "Capacity Forecast",
    definition: "Predicted capacity risk and time-to-exhaustion for network resources.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/capacity-forecast).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-situation-reports": {
    title: "Situation Reports",
    definition: "Narrative summaries of current network situations generated by the intelligence pipeline.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/situation-reports).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-threats": {
    title: "Threat Intelligence",
    definition: "Security and network threats identified by the intelligence pipeline, with severity and mitigation status.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/threats).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-recommendations": {
    title: "Optimization Recommendations",
    definition: "Suggested network optimizations ranked by expected impact.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/recommendations).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-patterns": {
    title: "Pattern Analysis",
    definition: "Recurring patterns detected across network alerts and metrics.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/pattern-analysis).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-trends": {
    title: "Alert Trend Analysis",
    definition: "Alert volume and severity trends over time.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/trend-analysis).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-fatigue": {
    title: "Channel Fatigue Scores",
    definition: "How saturated each notification channel is, to help avoid alert fatigue.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/fatigue-scores).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },
  "intel-api-health": {
    title: "API Health Insights",
    definition: "Intelligence-pipeline view of API health, correlating errors and latency with network events.",
    source: "Network Intelligence Orchestrator pushes via REST/MCP (/api/wnoc/intelligence/api-health).",
    demoSource: "Seeded demo data (Demo badge shown) — the orchestrator has not pushed real data yet.",
    recency: LIVE_30S,
  },

  // ---- Subscriber Portal (me-* pages) ----
  "me-active-line": {
    title: "Active Line",
    definition: "Your current plan, its status (active, suspended, cancelled, or pending activation), your phone number, and the SIM (ICCID) attached to it.",
    source: "Your subscription record in your account (/api/v1/me/subscriptions), enriched with your plan's name and price.",
    recency: ON_LOAD,
  },
  "me-usage-cycle": {
    title: "This Cycle's Usage",
    definition: "How much data, voice, and text you've used so far in your current billing cycle, versus what your plan includes. \"Unlimited\" means your plan has no cap for that service.",
    source: "Usage records logged against your active subscription in your account (/api/v1/me/usage remaining).",
    recency: ON_LOAD,
  },
  "me-usage-history": {
    title: "Usage Totals",
    definition: "Your total data (GB), voice minutes, and text messages recorded across all usage history on this subscription — not just the current cycle.",
    source: "All usage records stored for your subscription in your account (/api/v1/me/usage summary).",
    recency: ON_LOAD,
  },
  "me-next-bill": {
    title: "Next Bill",
    definition: "An estimate of your next charge, based on your current plan's price and your billing cycle end date. Actual invoices can differ if you change plans mid-cycle.",
    source: "Your active subscription's plan price and billing cycle dates in your account (/api/v1/me/subscriptions).",
    recency: ON_LOAD,
  },
  "me-recent-invoices": {
    title: "Recent Invoices",
    definition: "Your most recent invoices with their amounts. See the Billing page for the full list and downloads.",
    source: "Invoices issued to your account (/api/v1/me/invoices).",
    recency: ON_LOAD,
  },
  "me-billing-invoices": {
    title: "Invoices",
    definition: "All invoices issued to your account, with status (paid, sent, or overdue), due dates, and totals. You can download each one.",
    source: "Invoice records for your account (/api/v1/me/invoices).",
    recency: ON_LOAD,
  },
  "me-billing-payments": {
    title: "Payments",
    definition: "Payments recorded on your account: what was paid, when, with which method, and whether it completed.",
    source: "Payment records for your account (/api/v1/me/payments).",
    recency: ON_LOAD,
  },
  "me-billing-methods": {
    title: "Payment Methods",
    definition: "The cards saved on your account. Only the card brand, last 4 digits, and expiry are stored — never the full card number.",
    source: "Payment methods saved to your account (/api/v1/me/payment-methods).",
    recency: ON_LOAD,
  },
  "me-subscriptions": {
    title: "Your Subscriptions",
    definition: "Every plan on your account with its current status, price, phone number, and billing cycle. A \"created\" plan is waiting for eSIM activation.",
    source: "Subscription records in your account (/api/v1/me/subscriptions), enriched with plan details.",
    recency: ON_LOAD,
  },
  "me-line-activity": {
    title: "eSIM & Number History",
    definition: "A timeline of actions taken on your line — eSIM activations, number changes, and any in-progress number transfer (port-in) with its carrier status.",
    source: "Line action history recorded for your account plus live port-in status from the Dot network platform (/api/v1/me/oxio/history and port-in-status).",
    recency: ON_LOAD,
  },
  "me-network-services": {
    title: "Your Network Services",
    definition: "The services your plan includes (data, voice, SMS, hotspot, Wi-Fi calling, voicemail, roaming) and whether each is provisioned — meaning switched on for your line.",
    source: "Your active subscription's plan features and line provisioning status in your account (/api/v1/me/network/services).",
    recency: ON_LOAD,
  },
  "me-network-history": {
    title: "Change History",
    definition: "Saved snapshots of your plan configuration over time. Pick any two to compare what changed, or roll back to a previous configuration.",
    source: "Configuration snapshots saved for your subscription in your account (/api/v1/me/subscriptions network-snapshots).",
    recency: ON_LOAD,
  },

  // ---- Advanced Network Insights (BrandIQ) ----
  "ani-active-lines": {
    title: "Active Lines",
    definition: "Total number of lines currently in an active state across the selected brands — every line that can place calls or use data right now.",
    source: "Planned BrandIQ network data pipeline (line status feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-activation-split": {
    title: "Activated vs Pending Lines",
    definition: "How many lines have completed activation versus how many are still waiting (for example, an eSIM issued but not yet downloaded and attached).",
    source: "Planned BrandIQ network data pipeline (activation lifecycle feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-sim-inventory": {
    title: "SIM / eSIM Inventory Status",
    definition: "Counts of SIM profiles by form factor (eSIM vs physical SIM) and state (assigned to a subscriber vs still available in inventory).",
    source: "Planned BrandIQ network data pipeline (SIM inventory feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-port-activity": {
    title: "Port-In / Port-Out Activity",
    definition: "Numbers transferred into your brands from other carriers (port-ins) versus numbers leaving to other carriers (port-outs). The sparkline shows the net porting balance over the window.",
    source: "Planned BrandIQ network data pipeline (number portability feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-port-ins": {
    title: "Port-Ins",
    definition: "Phone numbers transferred into your brands from other carriers in the window. A rising number means new subscribers are bringing their existing numbers with them.",
    source: "Planned BrandIQ network data pipeline (number portability feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-port-outs": {
    title: "Port-Outs",
    definition: "Phone numbers that left your brands for other carriers in the window. A rising number is an early churn warning — subscribers are taking their numbers elsewhere.",
    source: "Planned BrandIQ network data pipeline (number portability feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-lifecycle-stages": {
    title: "Subscriber Lifecycle Stages",
    definition: "Share of the subscriber base in each lifecycle stage — onboarding, active, heavy-use, at risk, dormant, and recently churned.",
    source: "Planned BrandIQ network data pipeline (subscriber lifecycle tracking). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-usage-data": {
    title: "Data Consumption",
    definition: "Total mobile data consumed across all lines in the window, with a trend line across the period.",
    source: "Planned BrandIQ network data pipeline (usage metering feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-usage-voice": {
    title: "Voice Usage",
    definition: "Total voice minutes used across all lines in the window, with a trend line across the period.",
    source: "Planned BrandIQ network data pipeline (usage metering feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-usage-sms": {
    title: "SMS Utilization",
    definition: "Total text messages sent across all lines in the window, with a trend line across the period.",
    source: "Planned BrandIQ network data pipeline (usage metering feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-usage-roaming": {
    title: "Roaming Consumption",
    definition: "Data consumed while subscribers were roaming outside their home network, with a trend line across the period.",
    source: "Planned BrandIQ network data pipeline (roaming usage feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-usage-hotspot": {
    title: "Hotspot Usage",
    definition: "Data consumed through personal hotspot / tethering, identified by the network's traffic classification, with a trend line across the period.",
    source: "Planned BrandIQ network data pipeline (DPI traffic classification). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-usage-shared-pool": {
    title: "Shared Pool Utilization",
    definition: "How much of the shared data pools (family and team plans) has been consumed so far in the current cycle.",
    source: "Planned BrandIQ network data pipeline (shared pool metering). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-usage-booster": {
    title: "Booster Consumption",
    definition: "Booster packs purchased and consumed in the window — extra data, minutes, or roaming add-ons on top of the base plan.",
    source: "Planned BrandIQ network data pipeline (booster charging events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-fin-wallet": {
    title: "Wallet Balances",
    definition: "Total prepaid wallet balance held across all subscriber accounts, plus the average balance per wallet.",
    source: "Planned BrandIQ financial data pipeline (wallet ledger). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-fin-topups": {
    title: "Top-Up Activity",
    definition: "Number and dollar volume of wallet top-ups made in the window, with a trend line across the period.",
    source: "Planned BrandIQ financial data pipeline (payment events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-fin-renewals": {
    title: "Subscription Renewals",
    definition: "Subscriptions that successfully renewed in the window, and the share of due renewals that completed (renewal rate).",
    source: "Planned BrandIQ financial data pipeline (billing cycle events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-fin-billing-success": {
    title: "Recurring Billing Success",
    definition: "How recurring charges resolved: succeeded on first attempt, recovered after retry, or failed. High retry/failed shares point to payment-method problems.",
    source: "Planned BrandIQ financial data pipeline (recurring billing events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-billing-succeeded": {
    title: "Billing Succeeded",
    definition: "Share of recurring charges that went through on the first attempt — the healthy baseline for automatic renewals.",
    source: "Planned BrandIQ financial data pipeline (recurring billing events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-billing-retry": {
    title: "Recovered on Retry",
    definition: "Share of recurring charges that failed at first but were recovered by an automatic retry. A growing share points to expiring cards or intermittent payment issues.",
    source: "Planned BrandIQ financial data pipeline (recurring billing events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-billing-failed": {
    title: "Billing Failed",
    definition: "Share of recurring charges that could not be collected even after retries. These accounts risk suspension and need payment-method follow-up.",
    source: "Planned BrandIQ financial data pipeline (recurring billing events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-ops-activation-rate": {
    title: "Activation Success Rate",
    definition: "Percentage of activation attempts that completed successfully in the window, with the failure share alongside and a trend across the period.",
    source: "Planned BrandIQ network data pipeline (activation events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-ops-provisioning": {
    title: "Provisioning Lifecycle Status",
    definition: "Where in-flight provisioning jobs sit: completed, in progress, awaiting eSIM download, retryable failures, and failures needing manual review.",
    source: "Planned BrandIQ network data pipeline (provisioning state machine). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-ops-orders": {
    title: "Order Processing Visibility",
    definition: "Count of orders at each processing stage — received, validated, provisioning, shipped/delivered, and completed.",
    source: "Planned BrandIQ operational data pipeline (order management events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-dpi-labels": {
    title: "Traffic Label Breakdown",
    definition: "Share of total traffic tagged with special DPI labels beyond app categories: VPN, hotspot/tethering, enterprise, and unmetered/sponsored app traffic.",
    source: "Planned BrandIQ DPI pipeline (7,000+ app signature library). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-dpi-unmetered": {
    title: "Unmetered / Sponsored App Tracking",
    definition: "Share of traffic that does not count against subscriber data caps because a partner sponsors it, plus how many sponsored apps are being tracked.",
    source: "Planned BrandIQ DPI pipeline (sponsored-data policy rules). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-dpi-policy-flags": {
    title: "Fair-Usage / QoS Policy Flags",
    definition: "Lines currently flagged by policy: exceeding fair-usage thresholds, throttled by QoS rules, or drawing on sponsored-data allowances.",
    source: "Planned BrandIQ policy control pipeline (PCC events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-policy-fair-usage": {
    title: "Fair-Usage Flags",
    definition: "Lines that exceeded their plan's fair-usage threshold in the window and were flagged by policy — candidates for deprioritized speeds or an upsell conversation.",
    source: "Planned BrandIQ policy control pipeline (PCC events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-policy-qos-throttled": {
    title: "QoS Throttled Lines",
    definition: "Lines currently running at reduced speed because a quality-of-service rule kicked in (for example, after exhausting high-speed data).",
    source: "Planned BrandIQ policy control pipeline (PCC events). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-policy-sponsored-data": {
    title: "Sponsored-Data Lines",
    definition: "Lines actively drawing on a sponsored-data allowance — traffic a partner pays for, which does not count against the subscriber's own data cap.",
    source: "Planned BrandIQ policy control pipeline (sponsored-data rules). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-iot-pool": {
    title: "IoT Pool Consumption",
    definition: "Share of the shared IoT/M2M data pool consumed so far this cycle, with a trend across the period.",
    source: "Planned BrandIQ IoT pipeline (fleet pool metering). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-iot-devices": {
    title: "Active vs Inactive Devices",
    definition: "IoT/M2M devices that connected to the network in the window (active) versus registered devices with no recent connection (inactive).",
    source: "Planned BrandIQ IoT pipeline (device connectivity feed). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-iot-health": {
    title: "Device Connectivity Health",
    definition: "Fleet health rollup: healthy devices connecting normally, degraded devices with intermittent connectivity, and devices currently offline.",
    source: "Planned BrandIQ IoT pipeline (device health scoring). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-iot-thresholds": {
    title: "Threshold Monitoring",
    definition: "Devices or pools that breached their configured usage thresholds, and those approaching the limit and worth watching.",
    source: "Planned BrandIQ IoT pipeline (threshold alerting). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-threshold-breached": {
    title: "Thresholds Breached",
    definition: "IoT devices or pools that have already crossed their configured usage limit this cycle — overage charges or throttling may be in effect.",
    source: "Planned BrandIQ IoT pipeline (threshold alerting). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-threshold-warning": {
    title: "Approaching Limit",
    definition: "IoT devices or pools trending toward their usage limit (typically past 80%) but not over it yet — worth watching before the cycle ends.",
    source: "Planned BrandIQ IoT pipeline (threshold alerting). Not yet connected.",
    demoSource: "Demo/sample data — static values illustrating the future live pipeline.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-predict-churn-risk": {
    title: "Churn Risk Distribution",
    definition: "Preview of AI/ML churn prediction: share of subscribers scored as low, medium, or high risk of cancelling. Forward-looking — no real model runs yet.",
    source: "Planned next-generation BrandIQ AI/ML pipeline (churn prediction). Not yet built.",
    demoSource: "Demo/sample data — a preview of the future predictive capability, no real model output.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-predict-segments": {
    title: "Dynamic Segments",
    definition: "Preview of automatic subscriber grouping by behavior — usage patterns, travel, app engagement, and spend. Forward-looking — no real segmentation runs yet.",
    source: "Planned next-generation BrandIQ AI/ML pipeline (dynamic segmentation). Not yet built.",
    demoSource: "Demo/sample data — a preview of the future predictive capability, no real model output.",
    recency: "Static sample values; they only change with an app update.",
  },
  "ani-predict-recommendations": {
    title: "Recommendation Signals",
    definition: "Preview of the recommendation engine: subscribers the model would suggest boosters, roaming packs, or plan upgrades for. Forward-looking — no real model runs yet.",
    source: "Planned next-generation BrandIQ AI/ML pipeline (recommendation engine). Not yet built.",
    demoSource: "Demo/sample data — a preview of the future predictive capability, no real model output.",
    recency: "Static sample values; they only change with an app update.",
  },

  // ---- Advanced Network Insights: per-datapoint definitions ----
  "ani-activation-activated": aniDemoMetric(
    "Activated Lines",
    "Lines that completed activation and are fully in service — they can place calls and use data.",
    "network data pipeline (activation lifecycle feed)",
  ),
  "ani-activation-pending-activation": aniDemoMetric(
    "Pending Activation",
    "Lines issued but not yet activated — for example, an eSIM delivered but not yet downloaded and attached to the network.",
    "network data pipeline (activation lifecycle feed)",
  ),
  "ani-sim-esim-assigned": aniDemoMetric(
    "eSIM Assigned",
    "eSIM profiles currently assigned to a subscriber line.",
    "network data pipeline (SIM inventory feed)",
  ),
  "ani-sim-esim-available": aniDemoMetric(
    "eSIM Available",
    "eSIM profiles still available in inventory, ready to be issued to new lines.",
    "network data pipeline (SIM inventory feed)",
  ),
  "ani-sim-psim-assigned": aniDemoMetric(
    "pSIM Assigned",
    "Physical SIM cards currently assigned to a subscriber line.",
    "network data pipeline (SIM inventory feed)",
  ),
  "ani-sim-psim-available": aniDemoMetric(
    "pSIM Available",
    "Physical SIM cards still available in inventory, ready to ship or hand out.",
    "network data pipeline (SIM inventory feed)",
  ),
  "ani-lifecycle-onboarding": aniDemoMetric(
    "Onboarding",
    "Share of subscribers in their first days of service — recently activated and still setting up.",
    "network data pipeline (subscriber lifecycle tracking)",
  ),
  "ani-lifecycle-active": aniDemoMetric(
    "Active",
    "Share of subscribers with normal, steady usage — the healthy core of the base.",
    "network data pipeline (subscriber lifecycle tracking)",
  ),
  "ani-lifecycle-engaged-heavy-use": aniDemoMetric(
    "Engaged Heavy-Use",
    "Share of subscribers with well-above-average usage — highly engaged and often upsell candidates.",
    "network data pipeline (subscriber lifecycle tracking)",
  ),
  "ani-lifecycle-at-risk": aniDemoMetric(
    "At Risk",
    "Share of subscribers whose usage has dropped noticeably — an early sign they may cancel.",
    "network data pipeline (subscriber lifecycle tracking)",
  ),
  "ani-lifecycle-dormant": aniDemoMetric(
    "Dormant",
    "Share of subscribers with little or no network activity recently but still on an active plan.",
    "network data pipeline (subscriber lifecycle tracking)",
  ),
  "ani-lifecycle-churned-90d": aniDemoMetric(
    "Churned (90d)",
    "Share of the base that cancelled within the last 90 days.",
    "network data pipeline (subscriber lifecycle tracking)",
  ),
  "ani-prov-completed": aniDemoMetric(
    "Provisioning Completed",
    "Provisioning jobs that finished successfully — the line is fully set up on the network.",
    "network data pipeline (provisioning state machine)",
  ),
  "ani-prov-in-progress": aniDemoMetric(
    "Provisioning In Progress",
    "Provisioning jobs currently running through their setup steps.",
    "network data pipeline (provisioning state machine)",
  ),
  "ani-prov-awaiting-esim-download": aniDemoMetric(
    "Awaiting eSIM Download",
    "Jobs waiting on the subscriber to download and install their eSIM profile.",
    "network data pipeline (provisioning state machine)",
  ),
  "ani-prov-failed-retryable": aniDemoMetric(
    "Failed — Retryable",
    "Provisioning jobs that failed on a transient error and will be retried automatically.",
    "network data pipeline (provisioning state machine)",
  ),
  "ani-prov-failed-needs-review": aniDemoMetric(
    "Failed — Needs Review",
    "Provisioning jobs that failed in a way automation cannot fix — they need manual attention.",
    "network data pipeline (provisioning state machine)",
  ),
  "ani-order-received": aniDemoMetric(
    "Orders Received",
    "New orders that entered the pipeline and are waiting to be checked.",
    "operational data pipeline (order management events)",
  ),
  "ani-order-validated": aniDemoMetric(
    "Orders Validated",
    "Orders that passed validation (payment, identity, plan eligibility) and are ready for provisioning.",
    "operational data pipeline (order management events)",
  ),
  "ani-order-provisioning": aniDemoMetric(
    "Orders Provisioning",
    "Orders whose line and SIM are being set up on the network right now.",
    "operational data pipeline (order management events)",
  ),
  "ani-order-shipped-delivered": aniDemoMetric(
    "Orders Shipped / Delivered",
    "Orders with a physical SIM or device shipped or already delivered to the subscriber.",
    "operational data pipeline (order management events)",
  ),
  "ani-order-completed": aniDemoMetric(
    "Orders Completed",
    "Orders fully finished — service is active and the order is closed out.",
    "operational data pipeline (order management events)",
  ),
  "ani-traffic-vpn-traffic": aniDemoMetric(
    "VPN Traffic",
    "Share of total traffic identified as running through a VPN tunnel.",
    "DPI pipeline (7,000+ app signature library)",
  ),
  "ani-traffic-hotspot-traffic": aniDemoMetric(
    "Hotspot Traffic",
    "Share of total traffic identified as personal hotspot / tethering usage.",
    "DPI pipeline (7,000+ app signature library)",
  ),
  "ani-traffic-enterprise-traffic": aniDemoMetric(
    "Enterprise Traffic",
    "Share of total traffic tagged as enterprise apps and services (VPNs to corporate networks, business tools).",
    "DPI pipeline (7,000+ app signature library)",
  ),
  "ani-traffic-unmetered-sponsored-apps": aniDemoMetric(
    "Unmetered / Sponsored Apps",
    "Share of total traffic from partner-sponsored apps that does not count against subscriber data caps.",
    "DPI pipeline (sponsored-data policy rules)",
  ),
  "ani-iot-devices-active": aniDemoMetric(
    "Active Devices",
    "IoT/M2M devices that connected to the network within the reporting window.",
    "IoT pipeline (device connectivity feed)",
  ),
  "ani-iot-devices-inactive": aniDemoMetric(
    "Inactive Devices",
    "Registered IoT/M2M devices with no network connection in the reporting window.",
    "IoT pipeline (device connectivity feed)",
  ),
  "ani-iot-health-healthy": aniDemoMetric(
    "Healthy Devices",
    "Devices connecting normally with no signal or session problems detected.",
    "IoT pipeline (device health scoring)",
  ),
  "ani-iot-health-degraded": aniDemoMetric(
    "Degraded Devices",
    "Devices with intermittent connectivity, weak signal, or repeated session drops.",
    "IoT pipeline (device health scoring)",
  ),
  "ani-iot-health-offline": aniDemoMetric(
    "Offline Devices",
    "Devices that should be connected but are currently unreachable.",
    "IoT pipeline (device health scoring)",
  ),
  "ani-churn-low-risk": aniDemoMetric(
    "Low Churn Risk",
    "Share of subscribers the model would score as unlikely to cancel — stable usage and payments.",
    "churn prediction",
    { preview: true },
  ),
  "ani-churn-medium-risk": aniDemoMetric(
    "Medium Churn Risk",
    "Share of subscribers showing some warning signs (declining usage, payment retries) — worth a retention touch.",
    "churn prediction",
    { preview: true },
  ),
  "ani-churn-high-risk": aniDemoMetric(
    "High Churn Risk",
    "Share of subscribers the model would flag as likely to cancel soon — prime candidates for retention offers.",
    "churn prediction",
    { preview: true },
  ),
  "ani-segment-heavy-streamers": aniDemoMetric(
    "Heavy Streamers",
    "Subscribers whose usage is dominated by video and audio streaming.",
    "dynamic segmentation",
    { preview: true },
  ),
  "ani-segment-frequent-travelers": aniDemoMetric(
    "Frequent Travelers",
    "Subscribers who roam regularly — natural candidates for roaming packs.",
    "dynamic segmentation",
    { preview: true },
  ),
  "ani-segment-hotspot-first-users": aniDemoMetric(
    "Hotspot-First Users",
    "Subscribers who use their line mainly as a hotspot for other devices.",
    "dynamic segmentation",
    { preview: true },
  ),
  "ani-segment-low-engagement-lines": aniDemoMetric(
    "Low-Engagement Lines",
    "Lines with minimal activity — candidates for win-back campaigns or plan right-sizing.",
    "dynamic segmentation",
    { preview: true },
  ),
  "ani-rec-booster-pack-candidates": aniDemoMetric(
    "Booster Pack Candidates",
    "Subscribers the model would suggest a data/minutes booster to, based on running out before cycle end.",
    "recommendation engine",
    { preview: true },
  ),
  "ani-rec-roaming-pack-candidates": aniDemoMetric(
    "Roaming Pack Candidates",
    "Subscribers with upcoming or recurring travel patterns the model would offer a roaming pack.",
    "recommendation engine",
    { preview: true },
  ),
  "ani-rec-plan-upgrade-candidates": aniDemoMetric(
    "Plan Upgrade Candidates",
    "Subscribers consistently outgrowing their current plan the model would suggest an upgrade to.",
    "recommendation engine",
    { preview: true },
  ),
};

// Report metric help is generated from the same registry that drives the
// catalogue and PDF, preventing labels and provenance guidance from drifting.
for (const report of brandIqReportCatalogue) {
  for (const metric of report.fields) {
    METRIC_DEFINITIONS[`brandiq-report-${report.key}-${metric.key}`] = {
      title: metric.label,
      definition: `${metric.definition} Formula: ${metric.formula} Time boundary: ${report.comparison}`,
      source: `${metric.source} ${report.privacy}`,
      demoSource: `Unified app demo lifecycle fixture. ${report.privacy}`,
      recency: report.freshness,
    };
  }
}
