// Task #444: Seed a few demo wholesale invoices so the Finance / Revenue
// Assurance review queue has something to act on before the calculation engine
// (later phase) produces real runs. Idempotent on invoice_number — existing
// rows are left untouched so reviewers' decisions, adjustments, and committed
// state survive reboots.

type LineSeed = {
  modelCode: string;
  description: string;
  quantity: string;
  unit: string;
  unitRateCents: number;
};

type AnomalySeed = {
  flagType: string;
  severity: string;
  metric: Record<string, unknown>;
};

type InvoiceSeed = {
  invoiceNumber: string;
  billingPeriod: string;
  currency: string;
  lines: LineSeed[];
  anomalies: AnomalySeed[];
};

const INVOICE_SEEDS: InvoiceSeed[] = [
  {
    invoiceNumber: "INV-DEMO-0001",
    billingPeriod: "2026-05",
    currency: "USD",
    lines: [
      { modelCode: "M01", description: "Line activations (NRC)", quantity: "420", unit: "line", unitRateCents: 500 },
      { modelCode: "M02", description: "Monthly recurring access", quantity: "3800", unit: "line", unitRateCents: 250 },
      { modelCode: "M05", description: "Data overage", quantity: "1240", unit: "gb", unitRateCents: 150 },
    ],
    anomalies: [
      {
        flagType: "mom_swing",
        severity: "warning",
        metric: { current: 1306000, prior: 980000, deltaPct: 33.3 },
      },
    ],
  },
  {
    invoiceNumber: "INV-DEMO-0002",
    billingPeriod: "2026-05",
    currency: "USD",
    lines: [
      { modelCode: "M02", description: "Monthly recurring access", quantity: "2600", unit: "line", unitRateCents: 250 },
      { modelCode: "M08", description: "Roaming usage", quantity: "540", unit: "gb", unitRateCents: 300 },
    ],
    anomalies: [],
  },
  {
    invoiceNumber: "INV-DEMO-0003",
    billingPeriod: "2026-04",
    currency: "USD",
    lines: [
      { modelCode: "M02", description: "Monthly recurring access", quantity: "5100", unit: "line", unitRateCents: 250 },
      { modelCode: "M07", description: "Long-distance minutes", quantity: "18200", unit: "minute", unitRateCents: 4 },
      { modelCode: "M09", description: "eSIM provisioning", quantity: "310", unit: "eSIM", unitRateCents: 200 },
    ],
    anomalies: [
      {
        flagType: "near_zero",
        severity: "critical",
        metric: { current: 0, prior: 870000, note: "Usage feed missing for 3 brands" },
      },
    ],
  },
];

export async function seedDemoInvoices(client: any): Promise<void> {
  // Best-effort brand association: use the first brand if one exists.
  let brandId: string | null = null;
  try {
    const { rows } = await client.query(`SELECT id FROM brands ORDER BY created_at ASC LIMIT 1`);
    brandId = rows[0]?.id ?? null;
  } catch {
    brandId = null;
  }

  for (const seed of INVOICE_SEEDS) {
    const existing = await client.query(
      `SELECT id FROM wholesale_invoices WHERE invoice_number = $1 LIMIT 1`,
      [seed.invoiceNumber],
    );
    if (existing.rows.length > 0) continue;

    const subtotalCents = seed.lines.reduce(
      (sum, l) => sum + Math.round(parseFloat(l.quantity) * l.unitRateCents),
      0,
    );

    const inserted = await client.query(
      `INSERT INTO wholesale_invoices
         (run_id, brand_id, billing_period, status, currency, subtotal_cents, adjustments_cents, total_cents, invoice_number)
       VALUES (NULL, $1, $2, 'DRAFT', $3, $4, 0, $4, $5)
       RETURNING id`,
      [brandId, seed.billingPeriod, seed.currency, subtotalCents, seed.invoiceNumber],
    );
    const invoiceId = inserted.rows[0].id as string;

    let sortOrder = 0;
    for (const l of seed.lines) {
      const lineSubtotal = Math.round(parseFloat(l.quantity) * l.unitRateCents);
      await client.query(
        `INSERT INTO wholesale_invoice_line_items
           (invoice_id, model_code, description, quantity, unit, unit_rate_cents, subtotal_cents, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [invoiceId, l.modelCode, l.description, l.quantity, l.unit, l.unitRateCents, lineSubtotal, sortOrder++],
      );
    }

    for (const a of seed.anomalies) {
      await client.query(
        `INSERT INTO billing_anomaly_flags
           (invoice_id, flag_type, severity, metric, resolved)
         VALUES ($1, $2, $3, $4::jsonb, FALSE)`,
        [invoiceId, a.flagType, a.severity, JSON.stringify(a.metric)],
      );
    }
  }
}
