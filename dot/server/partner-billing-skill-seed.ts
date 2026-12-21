// Task #442: Seed the Partner Billing operating doctrine as a first-class
// editable Skill on Ethos & Instructions (kind='partner_billing'). Idempotent
// — inserts only when no row with the reserved kind exists, and backfills the
// body only when empty so admin edits are never trampled.

export const PARTNER_BILLING_SKILL_NAME = "Partner Billing Operating Doctrine";
export const PARTNER_BILLING_SKILL_KIND = "partner_billing";

export const PARTNER_BILLING_SKILL_BODY = `# Partner Billing — Operating Doctrine (Wholesale B2B)

Partner Billing is the **wholesale** billing surface: we bill our brand/partner
organizations once per cycle for the wholesale network services they consumed.
It is one level up from subscriber (B2C) billing — per Brand/Organization, not
per end-user line — and it is **contract-driven, dual-approved, and immutable
once committed**.

## Core Principles
1. **One source of truth per contract.** Every brand's billing is governed by an
   approved **Billing Spec** derived from its wholesale contract. Specs are
   versioned; an amendment creates a new version and never mutates a prior one.
2. **Money is integer cents.** Never store or compute monetary values as floats.
3. **Immutable after commit.** Once an invoice is COMMITTED it is never edited.
   Corrections happen only via credit-memo **adjustments** on a new document.
4. **Separation of duties.** Finance and Revenue Assurance approve in parallel;
   the same person cannot satisfy both approvals. High-value adjustments require
   dual approval.
5. **Everything is audited.** Every privileged action (run trigger, override,
   approval, role change, delivery) appends to the billing audit trail.

## The Model Registry (M01–M11)
Each billable concept is a registered **model** with declared required inputs,
proration strategy, and overage behavior:
- **M01 Flat NRC per Line Activation** — non-recurring charge per activation.
- **M02 Flat MRC per Active Line** — per-line monthly fee, pro-rated daily.
- **M03 Flat MRC per Plan** — per-plan monthly fee, pro-rated daily.
- **M04 Flat NRC per eSIM Download** — non-recurring charge per eSIM download.
- **M05 Local Telecom-Unit Consumption** — usage priced per consumed unit.
- **M06 Local Telecom-Service Consumption** — usage priced per service event.
- **M07 International Long-Distance (PAYG)** — by zone rate table.
- **M08 International Roaming (PAYG)** — by per-country rate table.
- **M09 Minimum Commitment True-Up** — shortfall against a committed floor; always applied last.
- **M10 Professional Services Fees** — T&M or fixed-fee services.
- **M11 Hybrid Composition** — ordered array of M01–M10 plus an aggregation rule.

## Billing Run Lifecycle
QUEUED → GATING → CALCULATING → COMPLETED (or FAILED/CANCELLED). A **dry run**
shares the exact engine code but produces no committable invoices. The
**data-readiness gate** holds any brand whose usage data is incomplete; held
jobs surface a hold reason and never silently bill on partial data.

## Invoice State Machine
DRAFT → REV_ASSURANCE_REVIEW → FINANCE_REVIEW → APPROVED → COMMITTED →
DELIVERED → RECONCILED (with REJECTED as an off-ramp). Anomaly flags
(month-over-month swing, near-zero, missing commitment, model inconsistency)
must be reviewed before approval.

## Billing Roles
- **ops_admin** — operate runs, manage specs and rate tables, configure models.
- **finance** — finance-side invoice approval, manage adjustments.
- **rev_assurance** — revenue-assurance approval, review anomalies and disputes.
- **engineering** — read-only diagnostics across runs, specs, and audit.
Platform owners retain god-mode; admins manage billing-role assignments.

## Operating Rules for the AI Billing Agent
1. **Read-only by default.** Summarize runs, invoices, held jobs, anomalies, and
   specs without changing anything.
2. **Confirm before acting.** Any state change (trigger a run, simulate, approve)
   requires an explicit confirmation step before execution.
3. **Never invent numbers.** Quote only figures returned by the platform; if a
   value is unavailable, say so rather than estimating.
4. **Respect separation of duties.** Never suggest that one person satisfy both
   finance and revenue-assurance approval.
5. **Cite the spec.** When explaining a charge, reference the governing model
   (M01–M11) and the brand's approved Billing Spec version.
`;

export async function seedPartnerBillingSkill(client: any): Promise<void> {
  // Insert if missing (keyed on the reserved kind).
  await client.query(
    `INSERT INTO git_instructions (name, url, description, sort_order, body, kind, version, source_filename, source_mime_type)
     SELECT $1, $2, $3, $4, $5, $6, 1, NULL, 'text/markdown'
     WHERE NOT EXISTS (SELECT 1 FROM git_instructions WHERE kind = $6)`,
    [
      PARTNER_BILLING_SKILL_NAME,
      "https://github.com/oxio/partner-billing-doctrine",
      "Doctrine governing the wholesale Partner Billing surface: model registry, run lifecycle, invoice state machine, separation of duties, and AI billing agent rules. Editable on Ethos & Instructions.",
      101,
      PARTNER_BILLING_SKILL_BODY,
      PARTNER_BILLING_SKILL_KIND,
    ],
  );
  // Backfill body only when empty (never overwrite admin edits).
  await client.query(
    `UPDATE git_instructions
       SET body = $1, version = GREATEST(version, 1)
       WHERE kind = $2 AND (body IS NULL OR length(trim(body)) = 0)`,
    [PARTNER_BILLING_SKILL_BODY, PARTNER_BILLING_SKILL_KIND],
  );
  // One-time correction: the initial seed shipped an incorrect M01–M11
  // mapping. Self-heal any row still at the original version (< 2) to the
  // canonical doctrine, then bump it so admin edits afterwards are preserved.
  await client.query(
    `UPDATE git_instructions
       SET body = $1, version = 2
       WHERE kind = $2 AND version < 2`,
    [PARTNER_BILLING_SKILL_BODY, PARTNER_BILLING_SKILL_KIND],
  );
}
