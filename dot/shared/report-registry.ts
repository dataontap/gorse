// Task #811 — canonical BrandIQ lifecycle/revenue report catalogue.
// This is intentionally presentation-neutral: the API, catalogue PDF, and UI
// consume the same definitions so metric language cannot drift.

export const REPORT_PERIODS = ["day", "month", "year"] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

export const BRANDIQ_REPORT_KEYS = [
  "feature-changes",
  "device-line-pairs",
  "sim-swaps",
  "imei-changes",
  "purchases",
  "subscription-renewals",
  "disconnections-port-outs",
  "customer-experience",
  "activation-types",
  "revenue-by-plan",
] as const;
export type BrandIqReportKey = (typeof BRANDIQ_REPORT_KEYS)[number];

export interface ReportFieldDefinition {
  key: string;
  label: string;
  definition: string;
  formula: string;
  source: string;
  freshness: string;
}

export interface BrandIqReportDefinition {
  key: BrandIqReportKey;
  title: string;
  theme: "Revenue" | "Subscriber Base Development" | "Devices & SIMs" | "Network Features" | "Customer Experience" | "Operations";
  purpose: string;
  availability: "live" | "demo download" | "planned";
  eventType: string;
  categoryDimension: string;
  fields: ReportFieldDefinition[];
  filters: string[];
  supportedPeriods: readonly ReportPeriod[];
  cadence: string;
  comparison: string;
  sources: string[];
  freshness: string;
  privacy: string;
  presentation: "calendar" | "existing";
}

const periods = REPORT_PERIODS;
const commonFilters = ["Authorized brand (or all authorized brands)", "IANA timezone", "Calendar day, month, or year"];
const countField = (subject: string, source: string): ReportFieldDefinition => ({
  key: "count",
  label: subject,
  definition: `Number of ${subject.toLowerCase()} whose trusted occurrence time is inside the selected half-open calendar window.`,
  formula: "COUNT(reporting facts)",
  source,
  freshness: "As soon as the canonical event is recorded",
});
const comparisonField: ReportFieldDefinition = {
  key: "change",
  label: "Change vs prior period",
  definition: "Difference between the selected period and the immediately preceding equivalent calendar period.",
  formula: "current − previous; percent change is omitted when previous is zero or unavailable",
  source: "Calculated from reporting facts",
  freshness: "At query time",
};

function definition(
  input: Omit<BrandIqReportDefinition, "availability" | "supportedPeriods" | "filters" | "cadence" | "comparison" | "presentation">,
): BrandIqReportDefinition {
  return {
    ...input,
    availability: "live",
    presentation: "calendar",
    supportedPeriods: periods,
    filters: commonFilters,
    cadence: "On demand",
    comparison: "Day compares to previous calendar day; month to previous calendar month; year to previous calendar year, in the selected timezone.",
  };
}

export const brandIqReportRegistry: readonly BrandIqReportDefinition[] = [
  definition({
    key: "feature-changes", title: "Add-on & Network-feature Changes", theme: "Network Features",
    purpose: "Shows supported subscriber-level feature additions and removals. Live coverage currently begins with subscriber roaming preference changes; catalogue-plan edits are excluded.",
    eventType: "feature_change", categoryDimension: "feature",
    fields: [
      countField("Feature changes", "Canonical subscriber feature-preference mutations"),
      { key: "feature", label: "Feature and action", definition: "The normalized subscriber feature and whether it was enabled or disabled. Current live capture includes roaming_enabled.", formula: "GROUP BY feature, action", source: "Canonical subscriber feature-preference mutations", freshness: "As soon as the preference is committed" },
      comparisonField,
    ],
    sources: ["Subscriber roaming preference mutations"], freshness: "Near real time from the canonical preference transaction",
    privacy: "Aggregate counts only; no line or subscriber identifiers.",
  }),
  definition({
    key: "device-line-pairs", title: "Device & Line Pairs", theme: "Devices & SIMs",
    purpose: "Counts device-to-line pairings and pairing changes by device class without exposing device or line identifiers.",
    eventType: "device_line_pair", categoryDimension: "device_type",
    fields: [
      countField("Pairing changes", "Canonical device assignment history"),
      { key: "device_type", label: "Device class and pairing action", definition: "A safe device class grouped by paired, changed, or unpaired action; device and line identifiers are excluded.", formula: "GROUP BY device_type, action", source: "Canonical device assignment history", freshness: "As soon as the assignment is recorded" },
      comparisonField,
    ],
    sources: ["Device assignment history"], freshness: "Near real time",
    privacy: "Aggregate device classes only; IMEI, MSISDN, ICCID, and IMSI are excluded.",
  }),
  definition({
    key: "sim-swaps", title: "SIM Swaps", theme: "Devices & SIMs",
    purpose: "Splits completed SIM swaps by physical SIM (pSIM) and embedded SIM (eSIM).",
    eventType: "sim_swap", categoryDimension: "sim_type",
    fields: [
      countField("Completed SIM swaps", "Canonical SIM replacement flow"),
      { key: "sim_type", label: "SIM form factor", definition: "pSIM means a removable physical SIM; eSIM means an embedded downloadable SIM profile.", formula: "GROUP BY sim_type", source: "Canonical SIM replacement flow", freshness: "As soon as the provider-confirmed swap is persisted" },
      comparisonField,
    ],
    sources: ["SIM replacement flow", "Provider line events"], freshness: "Near real time",
    privacy: "Aggregate counts only; SIM credentials and identifiers are excluded.",
  }),
  definition({
    key: "imei-changes", title: "IMEI Changes on Lines", theme: "Devices & SIMs",
    purpose: "Counts trusted device-identity changes grouped by device type.",
    eventType: "imei_change", categoryDimension: "device_type",
    fields: [
      countField("IMEI changes", "Verified hardware device history; browser fingerprints are excluded"),
      { key: "device_type", label: "Device class", definition: "The safe device category recorded with a verified hardware-identity transition; browser/User-Agent fingerprints and the IMEI itself are excluded.", formula: "GROUP BY device_type", source: "Verified hardware device history", freshness: "As soon as the change is persisted" },
      comparisonField,
    ],
    sources: ["Verified hardware device history"], freshness: "Near real time",
    privacy: "IMEIs and line identifiers are never returned or stored as report dimensions.",
  }),
  definition({
    key: "purchases", title: "Purchases by Type", theme: "Revenue",
    purpose: "Splits completed purchases into plan, top-up, add-on, and other supported purchase types.",
    eventType: "purchase", categoryDimension: "purchase_type",
    fields: [
      countField("Completed purchases", "Canonical purchase/payment flow"),
      { key: "purchase_type", label: "Purchase type", definition: "The purchase classification captured at completion: plan, top-up, add-on, renewal, or another supported type.", formula: "GROUP BY purchase_type", source: "Canonical order flow", freshness: "As soon as the completed order is persisted" },
      comparisonField,
    ],
    sources: ["Payments", "Top-ups", "Subscription purchases"], freshness: "Near real time",
    privacy: "Aggregate counts and currency totals only; payment credentials are excluded.",
  }),
  definition({
    key: "subscription-renewals", title: "Subscription Renewals", theme: "Operations",
    purpose: "Shows renewal success and failure, including normalized failure reasons.",
    eventType: "renewal", categoryDimension: "outcome",
    fields: [
      countField("Renewal attempts", "Canonical renewal processor"),
      { key: "outcome", label: "Renewal outcome and reason", definition: "Successful or failed renewal attempts, with failed attempts grouped by a normalized non-sensitive status reason.", formula: "GROUP BY outcome, reason_code", source: "Canonical renewal orders and classified payment outcomes", freshness: "As soon as the outcome is persisted" },
      comparisonField,
    ],
    sources: ["Subscription renewal processor", "Payment outcomes"], freshness: "Near real time",
    privacy: "Aggregate outcome/reason counts only; gateway messages and subscriber identifiers are excluded.",
  }),
  definition({
    key: "disconnections-port-outs", title: "Disconnections & Port-outs", theme: "Subscriber Base Development",
    purpose: "Groups completed disconnections and outbound ports by normalized reason.",
    eventType: "disconnection", categoryDimension: "disconnection_type",
    fields: [
      countField("Disconnected lines", "Canonical cancellation and porting flows"),
      { key: "disconnection_type", label: "Disconnection type and reason", definition: "Normalized cancellation, deactivation, or port-out classification and safe reason code.", formula: "GROUP BY disconnection_type, reason_code", source: "Canonical cancellation, line, and porting flows", freshness: "As soon as completion is persisted" },
      comparisonField,
    ],
    sources: ["Subscription cancellations", "Completed outbound port requests"], freshness: "Near real time",
    privacy: "Aggregate reason counts only; free-form notes and phone numbers are excluded.",
  }),
  definition({
    key: "customer-experience", title: "CSAT & NPS", theme: "Customer Experience",
    purpose: "Reports response volumes and scores for customer satisfaction and Net Promoter Score.",
    eventType: "customer_feedback", categoryDimension: "feedback_type",
    fields: [
      countField("Survey responses", "CSAT and NPS response records"),
      { key: "feedback_type", label: "Survey type", definition: "CSAT is a 1–5 satisfaction score; NPS uses a 0–10 recommendation response to calculate a score from -100 to 100.", formula: "GROUP BY feedback_type", source: "CSAT and NPS response records", freshness: "At submission" },
      { key: "averageScore", label: "Average score", definition: "Arithmetic mean of eligible survey scores.", formula: "SUM(score) / response count", source: "CSAT and NPS responses", freshness: "At submission" },
      { key: "nps", label: "NPS", definition: "Promoter share minus detractor share on the standard −100 to 100 scale.", formula: "(promoters / NPS responses − detractors / NPS responses) × 100", source: "NPS responses", freshness: "At query time" },
      comparisonField,
    ],
    sources: ["Support CSAT responses", "NPS responses"], freshness: "Near real time",
    privacy: "Scores are aggregated; comments and respondent identifiers are excluded.",
  }),
  definition({
    key: "activation-types", title: "Port-in vs New-number Activations", theme: "Subscriber Base Development",
    purpose: "Compares completed port-in activations with activations using newly assigned numbers.",
    eventType: "activation", categoryDimension: "activation_type",
    fields: [
      countField("Completed activations", "Canonical line activation flow"),
      { key: "activation_type", label: "Activation type", definition: "A port-in keeps a transferred number; a new-number activation receives a newly assigned number.", formula: "GROUP BY activation_type", source: "Canonical line activation and completed inbound-port flows", freshness: "As soon as completion is persisted" },
      comparisonField,
    ],
    sources: ["Line activation flow", "Completed inbound port requests"], freshness: "Near real time",
    privacy: "Aggregate activation types only; numbers and activation credentials are excluded.",
  }),
  definition({
    key: "revenue-by-plan", title: "Revenue by Plan", theme: "Revenue",
    purpose: "Summarizes recognized revenue by captured plan and charge type, keeping every currency separate.",
    eventType: "revenue", categoryDimension: "plan",
    fields: [
      countField("Revenue postings", "Canonical completed charges"),
      { key: "plan", label: "Plan and charge type", definition: "The plan-name snapshot and normalized charge type recorded with the completed charge.", formula: "GROUP BY plan, charge_type", source: "Canonical completed payments", freshness: "As soon as the completed charge is persisted" },
      { key: "amountsByCurrency", label: "Revenue", definition: "Recognized charge value grouped by plan and charge type, separated by ISO currency.", formula: "SUM(amount_minor) by plan, charge type, and currency", source: "Completed charges and paid invoices", freshness: "Near real time" },
      comparisonField,
    ],
    sources: ["Completed payments", "Paid invoice line items", "Top-up charges"], freshness: "Near real time",
    privacy: "Aggregate plan/charge totals only; payer and transaction identifiers are excluded.",
  }),
] as const;

const existingReport = (
  key: BrandIqReportKey,
  title: string,
  theme: BrandIqReportDefinition["theme"],
  purpose: string,
  availability: BrandIqReportDefinition["availability"],
  source: string,
): BrandIqReportDefinition => ({
  key,
  title,
  theme,
  purpose,
  availability,
  eventType: "existing_surface",
  categoryDimension: "category",
  fields: [{
    key: "existing-report",
    label: "Report contents",
    definition: purpose,
    formula: "See the existing report for its displayed calculations.",
    source,
    freshness: availability === "live" ? "On page load" : "Static sample generated on download",
  }],
  filters: ["See the existing report surface"],
  supportedPeriods: [],
  cadence: "On demand",
  comparison: "Uses the comparison range shown by the existing report.",
  sources: [source],
  freshness: availability === "live" ? "On page load" : "Static sample generated on download",
  privacy: "Uses the aggregate privacy rules documented on the existing BrandIQ surface.",
  presentation: "existing",
});

/**
 * Complete canned-report catalogue. The ten calendar reports above remain the
 * queryable contract; the four pre-existing BrandIQ canned downloads are
 * documented here so the in-app catalogue and generated guide cover both.
 */
export const brandIqReportCatalogue: readonly BrandIqReportDefinition[] = [
  ...brandIqReportRegistry,
  existingReport(
    "revenue-by-plan",
    "Executive business snapshot",
    "Revenue",
    "MRR, churn, ARPU, CSAT, and NPS with brand-level trends and change notes.",
    "demo download",
    "BrandIQ Business KPI view",
  ),
  existingReport(
    "device-line-pairs",
    "Subscriber behavior watchlist",
    "Subscriber Base Development",
    "Line growth, activation flow, plan changes, device mix, and usage spikes by segment.",
    "demo download",
    "BrandIQ usage and lifecycle views",
  ),
  existingReport(
    "feature-changes",
    "Traffic and engagement intelligence",
    "Network Features",
    "App category usage, roaming, hotspot, and network activity patterns across brands.",
    "demo download",
    "BrandIQ network and digital views",
  ),
  existingReport(
    "subscription-renewals",
    "Financial and operational health",
    "Operations",
    "Renewals, top-ups, provisioning, inventory, and service issues that affect revenue.",
    "demo download",
    "BrandIQ operations and finance views",
  ),
] as const;

const reportMap = new Map(brandIqReportRegistry.map((report) => [report.key, report]));
export function getBrandIqReportDefinition(key: string): BrandIqReportDefinition | undefined {
  return reportMap.get(key as BrandIqReportKey);
}
