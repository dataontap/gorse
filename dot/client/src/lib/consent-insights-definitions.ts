// Shared definitions for the BrandIQ Advanced Network Insights document.
// Section 1: six new canned reports for BrandIQ.
// Section 2: ten consent-linked data reports & insights shown on both the
// BrandIQ page (personalization framing) and Risk Management (fraud framing).
// All items are UI stubs — no live data wiring yet.

export interface AdvancedCannedReport {
  id: string;
  title: string;
  summary: string;
  privacyApproach: string;
  fullDefinition: string;
  label: string;
  stub: true;
}

export interface ConsentLinkedInsight {
  id: string;
  title: string;
  summary: string;
  valueForClients: string;
  oxioExplanation: string;
  calloutNote?: string;
  fraudRelevant: boolean;
  stub: true;
}

export const advancedCannedReports: AdvancedCannedReport[] = [
  {
    id: "data-consumption-patterns",
    title: "Data Consumption Patterns",
    summary: "Daily/weekly aggregated volume, consistency, peak hours, session frequency & duration.",
    privacyApproach: "Fully aggregated; no individual logs",
    fullDefinition:
      "Daily/weekly aggregated volume, consistency, peak hours, session frequency & duration. Privacy approach: fully aggregated — no individual logs are exposed.",
    label: "Advanced network insight",
    stub: true,
  },
  {
    id: "network-stability-quality",
    title: "Network Stability & Quality",
    summary: "Aggregated signal strength trends, handover frequency, dropped connections, latency patterns.",
    privacyApproach: "Anonymized & aggregated per cohort",
    fullDefinition:
      "Aggregated signal strength trends, handover frequency, dropped connections, and latency patterns. Privacy approach: anonymized & aggregated per cohort.",
    label: "Advanced network insight",
    stub: true,
  },
  {
    id: "connectivity-uptime",
    title: "Connectivity Uptime",
    summary: "Cohort-level % time connected, roaming vs home network behavior, service availability.",
    privacyApproach: "Aggregated metrics only",
    fullDefinition:
      "Cohort-level percentage of time connected, roaming vs home network behavior, and service availability. Privacy approach: aggregated metrics only.",
    label: "Advanced network insight",
    stub: true,
  },
  {
    id: "mobility-signals-aggregated",
    title: "Mobility Signals (Aggregated)",
    summary: "High-level movement patterns and location stability at cohort level only.",
    privacyApproach: "Highly aggregated; no precise location",
    fullDefinition:
      "High-level movement patterns and location stability at cohort level only. Privacy approach: highly aggregated — no precise location data.",
    label: "Advanced network insight",
    stub: true,
  },
  {
    id: "network-breadth",
    title: "Network Breadth",
    summary: "Total number of unique phone numbers interacted with monthly (aggregated).",
    privacyApproach: "Fully aggregated cohort-level metric",
    fullDefinition:
      "Total number of unique phone numbers interacted with monthly, aggregated. Privacy approach: fully aggregated cohort-level metric.",
    label: "Advanced network insight",
    stub: true,
  },
  {
    id: "inbound-outbound-ratio",
    title: "Inbound-to-Outbound Ratio",
    summary: "Ratio of calls received vs calls made, aggregated at cohort level.",
    privacyApproach: "Fully aggregated; no individual call logs",
    fullDefinition:
      "Ratio of calls received vs calls made, aggregated at cohort level. Privacy approach: fully aggregated — no individual call logs are exposed.",
    label: "Advanced network insight",
    stub: true,
  },
];

export const consentLinkedInsights: ConsentLinkedInsight[] = [
  {
    id: "daily-weekly-data-usage",
    title: "Daily/Weekly Data Usage",
    summary: "Typical consumption volume by hour & day of week.",
    valueForClients:
      "Typical consumption volume by hour & day of week — powers proactive remittance nudges and membership reminders.",
    oxioExplanation: "Standard reporting/analytics.",
    fraudRelevant: false,
    stub: true,
  },
  {
    id: "peak-usage-window",
    title: "Peak Usage Window",
    summary: "Most active times for mobile data usage.",
    valueForClients:
      "Most active times for mobile data usage — the optimal timing for commerce suggestions and offers.",
    oxioExplanation: "Standard reporting/analytics.",
    fraudRelevant: false,
    stub: true,
  },
  {
    id: "data-heavy-behavior-patterns",
    title: "Data-Heavy Behavior Patterns",
    summary: "Heavy messaging, social, e-commerce or video use.",
    valueForClients:
      "Heavy messaging, social, e-commerce or video use — enables tailored local merchant and product recommendations.",
    oxioExplanation:
      "Higher data usage triggers more frequent interim session update records, so volume of data used over a given period can be determined from session records — however that is post-usage. If the intent is to notify customers, real-time notification thresholds can be triggered based on an included quota allowance or usage consumed; notifications may be percentage or fixed-volume based. Traffic labels (Deep Packet Inspection) can be used to differentiate underlying traffic types such as messaging, social media, video, etc.",
    calloutNote:
      "Traffic Labels (DPI) must be turned on to categorize data usage by type, which results in larger volumes of records to track and manage — the opposite of aggregation. Real-time notification thresholds (percentage or fixed volume vs quota) are the alternative.",
    fraudRelevant: false,
    stub: true,
  },
  {
    id: "connectivity-consistency",
    title: "Connectivity Consistency",
    summary: "Stability and reliability of the data connection over time.",
    valueForClients:
      "Stability and reliability of data connection over time — supports trust-building messages and membership communication.",
    oxioExplanation:
      "The Dot network itself has ample capacity to provide connectivity consistency — the bottleneck will be the RAN. Session Termination records can be used to determine why a session connection dropped (on the RAN side); these can be reported by the Dot analytics layer.",
    calloutNote:
      "Stability & reliability of cellular connectivity starts with the RAN (which is outside Dot's control) — the RAN is the bottleneck. Session-termination records identify why sessions dropped.",
    fraudRelevant: false,
    stub: true,
  },
  {
    id: "mobility-movement-patterns",
    title: "Mobility / Movement Patterns (Coarse)",
    summary: "Regular movement between locations, cell-based.",
    valueForClients:
      "Regular movement between locations (cell-based) — contextual suggestions based on daily patterns. Dot can track user movements over time via session event records; specific query logic is required to track movements over time. Not every cell movement is captured — session records are generated based on time and/or volume triggers.",
    oxioExplanation:
      "All Dot Event records include cell id via the 3GPP-User-Location-Info AVP. This is essentially the initial cell id used at the start of the session record and does not necessarily get updated as the user moves; however every session record includes the relevant cell at that point in time, so over time patterns can be derived. Dot can also deliver raw EDRs (Event Detail Records) to a nominated customer endpoint via Kafka, and can include the partner's unique ID within the EDRs if requested.",
    calloutNote:
      "Cell id comes from the 3GPP-User-Location-Info AVP on each session record. Raw EDR delivery via Kafka is possible, and a partner unique ID can be embedded in EDRs.",
    fraudRelevant: false,
    stub: true,
  },
  {
    id: "roaming-vs-home-behavior",
    title: "Roaming vs Home Behavior",
    summary: "Frequency and patterns of roaming.",
    valueForClients:
      "Frequency and patterns of roaming — relevant offers for frequent business travelers. Dot identifies that a customer is roaming in real time on initial connection: notifications and policies can be triggered on arrival, and customers can purchase roaming offers before departure that activate upon first arrival in country.",
    oxioExplanation:
      "Roaming is identified at both policy and charging level; Country Code/Network Code combinations validate and authorize session connections. The country location is identified on first connection so a suitable policy can be applied and/or notifications triggered; the roaming country/network/location is tracked through the whole session and made available in the EDRs (would require some development and interface agreement). For fraud management while roaming: all global traffic is first authorized against the user/service provisioned within the Dot platform (Policy Control & charging), and all connectivity/usage is managed against an available spend limit — so risk/fraud management for roaming can be controlled via a real-time quota allowance or available dollar spend at an individual service level. Roaming allowances may be configured by period (per day/24 hours, week, etc.), and roaming policies may also be defined as part of a plan (included allowance, available countries, etc.).",
    fraudRelevant: true,
    stub: true,
  },
  {
    id: "session-frequency-duration",
    title: "Session Frequency & Duration",
    summary: "How often and how long data sessions last.",
    valueForClients:
      "How often and how long data sessions last — detection of behavioral changes for contextual support. Session frequency/duration are implicit in the Dot network solution; duration & frequency data points are also available for voice calls.",
    oxioExplanation:
      "The Dot solution provides an always-connected model: if a customer has a cellular device turned on and in coverage, a session is continuously established and maintained until turned off, in airplane mode, or out of coverage — even if the customer also connects to a wifi network. Identifying and analyzing session termination events addresses this requirement.",
    fraudRelevant: false,
    stub: true,
  },
  {
    id: "sudden-usage-changes",
    title: "Sudden Usage Changes",
    summary: "Notable increases or drops in activity.",
    valueForClients: "Notable increases or drops in activity — proactive help or upgrade suggestions.",
    oxioExplanation:
      "AI can search and track patterns. Real-time policy/spend controls are applied to (data) usage, mitigating financial exposure associated with higher-risk services such as ILD & IR. High usage can also be detected in real time against a nominated threshold (percentage or fixed value) with a triggered notification message. Location & device changes can also be detected.",
    fraudRelevant: true,
    stub: true,
  },
  {
    id: "profile-deletion-wipe-reporting",
    title: "Profile Deletion / Wipe Reporting",
    summary: "Real-time push notification when a profile is deleted, wiped, or terminated.",
    valueForClients:
      "Real-time push notification when a profile is deleted/wiped/terminated — an immediate fraud alert independent of device connectivity.",
    oxioExplanation:
      "It should be possible to introduce a webhook for termination events — these are already published to Kafka, and an endpoint can be created to deliver the events. The partner-assigned unique id can be captured and included in relevant events (e.g. stored as an external id for a device or subscriber).",
    fraudRelevant: true,
    stub: true,
  },
  {
    id: "dynamic-eid-imei-verification",
    title: "Dynamic EID-to-IMEI Verification",
    summary: "Continuous binding check between EID and IMEI during network registration.",
    valueForClients:
      "Continuous binding check between EID and IMEI during network registration — real-time fraud detection on hardware-profile mismatch.",
    oxioExplanation:
      "Binding check between EID and IMEI during network eSIM registration is part of the Dot process; an eSIM can only be used in one device and cannot be duplicated or cloned. It can also be checked that a physical SIM is used in the designated device and not swapped (eSIM is assumed locked to IMEI by default). Example use cases: (1) a data-only service used in a tablet cannot be used in a smartphone — typically to avoid revenue cannibalisation; (2) Fixed Wireless Access locks the SIM-device to a cell location. These use cases are managed in Policy Control, applied through the Gx interface at the session connection stage — every time a customer changes SIM/eSIM a new data connection is established and the policies can be applied.",
    fraudRelevant: true,
    stub: true,
  },
];

export const consentIntroCopy = {
  brandiq:
    "Consent-linked, per-subscriber insights for personalization and analytics — usage rhythms, peak windows, mobility and connectivity signals that power tailored offers, nudges, and contextual support. Available only for subscribers who have given explicit consent.",
  risk:
    "Consent-linked, per-subscriber signals framed for fraud prevention — roaming behavior, sudden usage changes, profile deletion alerts, and EID-to-IMEI verification give real-time levers against SIM swap, device cloning, and spend abuse. Available only for subscribers who have given explicit consent.",
} as const;
