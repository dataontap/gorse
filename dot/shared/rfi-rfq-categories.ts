// Task #308 — Canonical telecom RFI/RFQ category superset + deterministic mapper.
// Single source of truth used by both the API (to compute per-tender coverage
// from existing tender_questions rows) and the client (to render tag/coverage UI).
//
// Edit this list to expand or rename canonical categories. Slugs are stable
// identifiers used in query params and persisted nowhere — recomputing
// `mapToCategory()` on every read is intentionally cheap.

export interface RfiRfqCategory {
  slug: string;
  label: string;
  description: string;
}

export const RFI_RFQ_CATEGORIES: readonly RfiRfqCategory[] = [
  { slug: "cell_location_mapping", label: "Cell Location Mapping", description: "Cell-site / sector inventory, cell ID lookup, geo-mapping." },
  { slug: "coverage_maps", label: "Coverage Maps", description: "Coverage layers, signal-strength heatmaps, gap analysis." },
  { slug: "slas_kpis", label: "SLAs & KPIs", description: "Service level agreements, KPIs, availability targets, MTTR." },
  { slug: "pricing", label: "Pricing & Commercials", description: "Pricing, rate cards, commercial terms, discounts." },
  { slug: "security", label: "Security & Compliance", description: "Security posture, certifications, audits, data protection." },
  { slug: "roaming", label: "Roaming", description: "International roaming, partner footprint, steering." },
  { slug: "mnp", label: "Number Portability (MNP)", description: "Inbound/outbound number portability, porting timelines." },
  { slug: "esim", label: "eSIM", description: "eSIM provisioning, SM-DP+, profile lifecycle, RSP." },
  { slug: "mops", label: "MOPs", description: "Methods of procedure, change management, runbooks." },
  { slug: "ota", label: "OTA", description: "Over-the-air updates, SIM OTA, cell broadcast." },
  { slug: "provisioning", label: "Provisioning", description: "Subscriber/line provisioning, activation, lifecycle." },
  { slug: "billing", label: "Billing", description: "Rating, charging, invoicing, mediation, taxation." },
  { slug: "support", label: "Support & Escalation", description: "Tiered support, escalation paths, ticketing." },
  { slug: "reporting", label: "Reporting & Analytics", description: "Dashboards, scheduled reports, raw data feeds." },
];

export const RFI_RFQ_CATEGORY_SLUGS = RFI_RFQ_CATEGORIES.map((c) => c.slug);
export type RfiRfqCategorySlug = (typeof RFI_RFQ_CATEGORIES)[number]["slug"];

const CATEGORY_BY_SLUG: Record<string, RfiRfqCategory> = Object.fromEntries(
  RFI_RFQ_CATEGORIES.map((c) => [c.slug, c]),
);

export function getCategory(slug: string): RfiRfqCategory | undefined {
  return CATEGORY_BY_SLUG[slug];
}

export function isCanonicalCategory(slug: string): boolean {
  return Object.prototype.hasOwnProperty.call(CATEGORY_BY_SLUG, slug);
}

// Keyword rules. First match wins, so order from most-specific to most-generic.
// Each rule lists case-insensitive substrings; if ANY appears in the combined
// (section + " " + question) text, the slug matches.
const KEYWORD_RULES: Array<{ slug: string; keywords: string[] }> = [
  { slug: "cell_location_mapping", keywords: ["cell location", "cell-location", "cell id", "cell-id", "cell site", "site mapping", "sector mapping", "node b", "nodeb", "enodeb", "gnodeb"] },
  { slug: "coverage_maps", keywords: ["coverage map", "coverage maps", "coverage area", "coverage layer", "heatmap", "signal strength", "rsrp", "rsrq", "footprint map"] },
  { slug: "mnp", keywords: ["number portability", "mnp", "porting", "port-in", "port out", "port-out", "ported number"] },
  { slug: "esim", keywords: ["esim", "e-sim", "euicc", "sm-dp", "smdp", "rsp", "remote sim provisioning", "activation code", "qr profile"] },
  { slug: "mops", keywords: ["mop", "method of procedure", "methods of procedure", "change management", "runbook", "change window"] },
  { slug: "ota", keywords: ["ota", "over-the-air", "over the air", "sim ota", "cell broadcast"] },
  { slug: "roaming", keywords: ["roaming", "roam ", "steering of roaming", "imsi roaming", "international visitor"] },
  { slug: "slas_kpis", keywords: ["sla", "service level", "kpi", "uptime", "availability target", "mttr", "mtbf", "response time"] },
  { slug: "pricing", keywords: ["pricing", "price ", "rate card", "tariff", "commercial", "cost ", "discount", "fee", "fees", "quote", "quotation"] },
  { slug: "security", keywords: ["security", "compliance", "iso 27001", "soc 2", "soc2", "gdpr", "ccpa", "encryption", "penetration test", "data protection", "privacy", "audit"] },
  { slug: "provisioning", keywords: ["provision", "activation", "lifecycle", "subscriber lifecycle", "line activation", "onboarding"] },
  { slug: "billing", keywords: ["billing", "invoice", "invoicing", "rating", "charging", "mediation", "cdr", "taxation", "tax engine"] },
  { slug: "support", keywords: ["support", "escalation", "ticketing", "help desk", "service desk", "noc support", "tier 1", "tier 2"] },
  { slug: "reporting", keywords: ["reporting", "report ", "analytics", "dashboard", "metrics", "data feed", "data export"] },
];

function normalizeText(input: string | null | undefined): string {
  return (input || "").toLowerCase();
}

/**
 * Slugify a free-form section name into a stable "custom/fused" category slug
 * (prefix `custom:`). Used when no canonical mapping is found but the source
 * still carries a meaningful section label worth surfacing as a tag.
 */
export function slugifyCustomCategory(section: string | null | undefined): string | null {
  const trimmed = (section || "").trim();
  if (!trimmed) return null;
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  if (!slug) return null;
  return `custom:${slug}`;
}

/**
 * Deterministic mapper: returns the canonical slug for a question, or a
 * `custom:<slug>` token derived from `section` when nothing matches, or
 * `null` when neither the question text nor the section provides any signal.
 *
 * Task #309: an admin-supplied `override` (canonical slug or `custom:<slug>`)
 * always wins over the deterministic mapping. Pass `null`/`undefined`/`""`
 * to fall back to the keyword + section heuristics.
 */
export function mapToCategory(
  section: string | null | undefined,
  question: string | null | undefined,
  override?: string | null,
): string | null {
  const trimmedOverride = (override || "").trim();
  if (trimmedOverride) {
    if (isCanonicalCategory(trimmedOverride) || trimmedOverride.startsWith("custom:")) {
      return trimmedOverride;
    }
    // Free-form label — slugify into a custom tag.
    const custom = slugifyCustomCategory(trimmedOverride);
    if (custom) return custom;
  }
  const haystack = `${normalizeText(section)} ${normalizeText(question)}`;
  if (haystack.trim()) {
    for (const rule of KEYWORD_RULES) {
      for (const kw of rule.keywords) {
        if (haystack.includes(kw)) return rule.slug;
      }
    }
  }
  return slugifyCustomCategory(section);
}

export interface TenderCategoryCoverage {
  /** Categories that appear in the tender; slug + question count. */
  present: Array<{ slug: string; label: string; count: number; canonical: boolean }>;
  /** Canonical superset slugs NOT present in the tender. */
  missing: Array<{ slug: string; label: string }>;
  /** Convenience counters for "8 / 14 categories covered". */
  canonicalCovered: number;
  canonicalTotal: number;
}

/**
 * Compute per-tender coverage from a list of {section, question} rows.
 * Custom (`custom:`-prefixed) tags are surfaced with `canonical=false` and the
 * humanised section as the label.
 */
export function computeCoverage(
  rows: Array<{ section?: string | null; question?: string | null; categoryOverride?: string | null }>,
): TenderCategoryCoverage {
  const counts = new Map<string, number>();
  const customLabels = new Map<string, string>();
  for (const row of rows) {
    const slug = mapToCategory(row.section ?? null, row.question ?? null, row.categoryOverride ?? null);
    if (!slug) continue;
    counts.set(slug, (counts.get(slug) ?? 0) + 1);
    if (slug.startsWith("custom:") && !customLabels.has(slug)) {
      // Prefer the override label when it produced this slug; otherwise fall
      // back to the section label that the slugifier was derived from.
      const overrideTrim = (row.categoryOverride || "").trim();
      const overrideSlug = overrideTrim ? slugifyCustomCategory(overrideTrim) : null;
      if (overrideTrim && (overrideSlug === slug || overrideTrim === slug)) {
        customLabels.set(slug, overrideTrim.replace(/^custom:/, "").replace(/_/g, " "));
      } else if (row.section) {
        customLabels.set(slug, row.section.trim());
      }
    }
  }
  const present = Array.from(counts.entries())
    .map(([slug, count]) => {
      const canonical = isCanonicalCategory(slug);
      const label = canonical
        ? CATEGORY_BY_SLUG[slug].label
        : customLabels.get(slug) || slug.replace(/^custom:/, "").replace(/_/g, " ");
      return { slug, label, count, canonical };
    })
    .sort((a, b) => {
      if (a.canonical !== b.canonical) return a.canonical ? -1 : 1;
      return b.count - a.count;
    });
  const presentCanonical = new Set(present.filter((p) => p.canonical).map((p) => p.slug));
  const missing = RFI_RFQ_CATEGORIES
    .filter((c) => !presentCanonical.has(c.slug))
    .map((c) => ({ slug: c.slug, label: c.label }));
  return {
    present,
    missing,
    canonicalCovered: presentCanonical.size,
    canonicalTotal: RFI_RFQ_CATEGORIES.length,
  };
}
