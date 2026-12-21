// Task #547: The canonical list of shareable data categories for the
// consented data monetization / value exchange feature. Server and client
// both import from here so the registry can never drift from the UI.
//
// Copy shown to the user lives in the translation files under
// `consent.cat.<id>.*`; the fields here are the fallback English strings and
// the machine-readable metadata (what unlocks where).

export interface ConsentCategoryDef {
  id: string;
  title: string;
  // Plain-language: exactly what is shared when granted.
  shares: string;
  // Plain-language: what the user gets in return.
  value: string;
}

export const CONSENT_CATEGORIES: ConsentCategoryDef[] = [
  {
    id: "network_diagnostics",
    title: "Network diagnostics for troubleshooting",
    shares:
      "Your line status, eSIM/SIM provisioning state, and recent connection events with OXIO support staff and the support assistant.",
    value:
      "Faster, more precise troubleshooting — support can see what's wrong without asking you to read out settings.",
  },
  {
    id: "usage_patterns",
    title: "Usage patterns for tailored offers",
    shares:
      "Aggregated usage rhythms (how much data/voice/SMS you use and when) — never the content of your traffic.",
    value: "Perks and plan offers matched to how you actually use your line.",
  },
  {
    id: "location_context",
    title: "Coarse location context",
    shares:
      "Country-level roaming/home context (which country your line is used in) — never precise location.",
    value: "Relevant local and travel offers, and better roaming support.",
  },
];

export const CONSENT_CATEGORY_IDS = CONSENT_CATEGORIES.map((c) => c.id);

export function isConsentCategory(id: string): boolean {
  return CONSENT_CATEGORY_IDS.includes(id);
}

// The category that gates richer diagnostics in support/troubleshooting views.
export const DIAGNOSTICS_CONSENT_CATEGORY = "network_diagnostics";

export const OFFER_CATEGORIES = ["insurance", "fintech", "perk", "plan_addon", "other"] as const;
export type OfferCategory = (typeof OFFER_CATEGORIES)[number];
