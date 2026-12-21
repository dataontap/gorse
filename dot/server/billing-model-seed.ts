// Seed the M01–M11 Partner Billing model registry. The canonical model
// definitions are the source of truth for the billing engine and spec tooling,
// so this seed upserts on `code`: missing models are inserted, and an existing
// model's definitional fields (name/category/description/inputs/proration/
// overage/validation) are corrected on each boot to prevent registry drift.
// `handler_ref` stays NULL in Phase 1; the calculation engine (later phase)
// wires the handlers.

type ModelSeed = {
  code: string;
  name: string;
  category: string;
  description: string;
  requiredInputs: string[];
  prorationStrategy: string;
  overageBehavior: string;
  validationRules: Record<string, unknown>;
};

export const BILLING_MODEL_SEEDS: ModelSeed[] = [
  {
    code: "M01",
    name: "Flat NRC per Line Activation",
    category: "one_time",
    description: "Flat non-recurring charge (NRC) billed once per line activation in the period.",
    requiredInputs: ["activationCount", "nrcPerActivationCents", "billingPeriod"],
    prorationStrategy: "none",
    overageBehavior: "none",
    validationRules: { nrcPerActivationCents: { min: 0 } },
  },
  {
    code: "M02",
    name: "Flat MRC per Active Line",
    category: "recurring",
    description: "Flat monthly recurring charge (MRC) per active line, pro-rated daily for mid-cycle activations and deactivations.",
    requiredInputs: ["activeLineCount", "mrcPerLineCents", "billingPeriod"],
    prorationStrategy: "daily",
    overageBehavior: "none",
    validationRules: { mrcPerLineCents: { min: 0 } },
  },
  {
    code: "M03",
    name: "Flat MRC per Plan",
    category: "recurring",
    description: "Flat monthly recurring charge (MRC) per subscribed plan, pro-rated daily for mid-cycle changes.",
    requiredInputs: ["planCounts", "mrcPerPlanCents", "billingPeriod"],
    prorationStrategy: "daily",
    overageBehavior: "none",
    validationRules: { mrcPerPlanCents: { min: 0 } },
  },
  {
    code: "M04",
    name: "Flat NRC per eSIM Download",
    category: "one_time",
    description: "Flat non-recurring charge (NRC) billed once per eSIM profile download/provision in the period.",
    requiredInputs: ["esimDownloadCount", "nrcPerDownloadCents"],
    prorationStrategy: "none",
    overageBehavior: "none",
    validationRules: { nrcPerDownloadCents: { min: 0 } },
  },
  {
    code: "M05",
    name: "Local Telecom-Unit Consumption",
    category: "usage",
    description: "Usage-based billing for local telecom units consumed (e.g. data GB, voice minutes, SMS), priced per unit.",
    requiredInputs: ["unitType", "consumedUnits", "ratePerUnitCents"],
    prorationStrategy: "none",
    overageBehavior: "tiered",
    validationRules: { consumedUnits: { min: 0 } },
  },
  {
    code: "M06",
    name: "Local Telecom-Service Consumption",
    category: "usage",
    description: "Usage-based billing for consumed local telecom services (value-added services, service bundles), priced per service event.",
    requiredInputs: ["serviceType", "serviceEvents", "ratePerEventCents"],
    prorationStrategy: "none",
    overageBehavior: "tiered",
    validationRules: { serviceEvents: { min: 0 } },
  },
  {
    code: "M07",
    name: "International Long-Distance (PAYG)",
    category: "usage",
    description: "Pay-as-you-go international long-distance billed by destination zone using a versioned zone rate table.",
    requiredInputs: ["callRecords", "rateTableId"],
    prorationStrategy: "none",
    overageBehavior: "flat_rate",
    validationRules: { rateTableId: { required: true, tableType: "zone" } },
  },
  {
    code: "M08",
    name: "International Roaming (PAYG)",
    category: "usage",
    description: "Pay-as-you-go international roaming billed by visited country using a versioned per-country rate table.",
    requiredInputs: ["roamingRecords", "rateTableId"],
    prorationStrategy: "none",
    overageBehavior: "flat_rate",
    validationRules: { rateTableId: { required: true, tableType: "country" } },
  },
  {
    code: "M09",
    name: "Minimum Commitment True-Up",
    category: "commitment",
    description: "Contractual minimum spend floor; bills the shortfall when actual charges fall below the committed minimum. Always applied last, after all other models.",
    requiredInputs: ["committedMinimumCents", "actualChargesCents"],
    prorationStrategy: "none",
    overageBehavior: "none",
    validationRules: { committedMinimumCents: { min: 0 }, applyOrder: "last" },
  },
  {
    code: "M10",
    name: "Professional Services Fees",
    category: "professional_services",
    description: "Time-and-materials or fixed-fee professional services (integration, custom work, support uplift) delivered in the period.",
    requiredInputs: ["lineItems"],
    prorationStrategy: "none",
    overageBehavior: "none",
    validationRules: {},
  },
  {
    code: "M11",
    name: "Hybrid Composition",
    category: "composite",
    description: "Composite model: an ordered array of component models (M01–M10) plus an aggregation rule that combines their outputs into a single charge.",
    requiredInputs: ["components", "aggregationRule"],
    prorationStrategy: "none",
    overageBehavior: "none",
    validationRules: { components: { itemsFrom: ["M01", "M02", "M03", "M04", "M05", "M06", "M07", "M08", "M09", "M10"], ordered: true }, aggregationRule: { required: true } },
  },
];

export async function seedBillingModels(client: any): Promise<void> {
  for (const m of BILLING_MODEL_SEEDS) {
    await client.query(
      `INSERT INTO billing_models
         (code, name, category, description, required_inputs, proration_strategy, overage_behavior, validation_rules, handler_ref, version, status)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::jsonb, NULL, 1, 'active')
       ON CONFLICT (code) DO UPDATE SET
         name = EXCLUDED.name,
         category = EXCLUDED.category,
         description = EXCLUDED.description,
         required_inputs = EXCLUDED.required_inputs,
         proration_strategy = EXCLUDED.proration_strategy,
         overage_behavior = EXCLUDED.overage_behavior,
         validation_rules = EXCLUDED.validation_rules,
         updated_at = now()`,
      [
        m.code,
        m.name,
        m.category,
        m.description,
        JSON.stringify(m.requiredInputs),
        m.prorationStrategy,
        m.overageBehavior,
        JSON.stringify(m.validationRules),
      ],
    );
  }
}
