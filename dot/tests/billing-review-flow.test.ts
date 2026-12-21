// Invoice approval / commit flow — driver-bug regression guard (Task #451)
//
// The dual-approval workflow in server/billing-review.ts gates on two column
// values that the neon-http driver reads INCORRECTLY:
//
//   * billing_anomaly_flags.resolved  (boolean) — every boolean reads back
//     `false` through neon-http regardless of the stored value.
//   * wholesale_invoices.committed_at (timestamp) — every timestamp reads
//     back `null` through neon-http regardless of the stored value.
//
// billing-review.ts works around both by reading them through SQL casts
// (`(resolved)::int`, `committed_at::text`). If a future refactor re-introduces
// a raw boolean/timestamp read, the gate breaks SILENTLY — e.g. a committed
// invoice could be re-committed (committed_at always reads null), or a resolved
// anomaly would never clear (resolved always reads false).
//
// These tests run the REAL service functions against the REAL neon-http `db`
// (the same driver production uses), so the workaround is genuinely exercised:
//
//   1. An anomaly flag must be cleared before an approve decision is accepted,
//      and approval succeeds once it is resolved (exercises the boolean cast —
//      without it, `resolved` would never read true and approval would stay
//      blocked forever).
//   2. Both Finance AND Revenue Assurance must approve before commit.
//   3. A committed invoice cannot be re-approved or re-committed (exercises the
//      timestamp cast — without it, committed_at reads null and the guards pass
//      when they must not).
//   4. An over-threshold adjustment stays pending until a DIFFERENT approver
//      decides it, and it blocks commit while pending.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ActorMeta } from "../server/billing-review";

// billing-review.ts imports @shared/db, which reads DATABASE_URL at module load
// time. Unlike the other suites we connect for real, so DATABASE_URL must be a
// live connection string (it is provided by the Replit environment).
process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || "billing-review-test-session-secret";
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error(
    "billing-review-flow.test.ts requires a live database URL — it exercises the real neon-http driver path.",
  );
}

const { db } = await import("@shared/db");
const { sql, inArray } = await import("drizzle-orm");
const {
  wholesaleInvoices,
  billingAnomalyFlags,
  billingAdjustments,
  billingAuditEvents,
  users,
} = await import("@shared/schema");
const {
  loadInvoiceReviewState,
  recordApproval,
  resolveAnomaly,
  commitInvoice,
  applyAdjustment,
  decideAdjustment,
  BillingReviewError,
  ADJUSTMENT_DUAL_APPROVAL_THRESHOLD_CENTS,
} = await import("../server/billing-review");

// ---------------------------------------------------------------------------
// Test fixtures: two distinct real reviewers so separation-of-duties is
// genuinely enforced (the service compares reviewer user ids), plus tracking
// of every row we create so the suite cleans up after itself.
// ---------------------------------------------------------------------------

const financeUserId = randomUUID();
const revUserId = randomUUID();
const createdInvoiceIds: string[] = [];
const createdUserIds = [financeUserId, revUserId];

function assertValidDate(value: unknown, label: string): void {
  assert.ok(value instanceof Date, `${label}: expected a Date, got ${String(value)}`);
  assert.ok(
    !Number.isNaN((value as Date).getTime()),
    `${label}: expected a VALID Date (neon-http reads this column as an Invalid Date without the ::text cast)`,
  );
}

function financeActor(): ActorMeta {
  return { userId: financeUserId, actorRole: "admin", billingRoles: ["finance"], isOwner: false };
}
function revActor(): ActorMeta {
  return { userId: revUserId, actorRole: "admin", billingRoles: ["rev_assurance"], isOwner: false };
}

async function createInvoice(): Promise<string> {
  const id = randomUUID();
  await db.insert(wholesaleInvoices).values({
    id,
    billingPeriod: "2026-06",
    status: "DRAFT",
    subtotalCents: 100_000,
    totalCents: 100_000,
  });
  createdInvoiceIds.push(id);
  return id;
}

async function addUnresolvedAnomaly(invoiceId: string): Promise<string> {
  const id = randomUUID();
  await db.insert(billingAnomalyFlags).values({
    id,
    invoiceId,
    flagType: "mom_swing",
    severity: "warning",
    metric: { current: 100, prior: 10, deltaPct: 900 },
    resolved: false,
  });
  return id;
}

before(async () => {
  await db.insert(users).values([
    { id: financeUserId, email: `finance-${financeUserId}@test.invalid`, role: "admin", name: "Finance Reviewer" },
    { id: revUserId, email: `rev-${revUserId}@test.invalid`, role: "admin", name: "Rev Assurance Reviewer" },
  ]);
});

after(async () => {
  // Audit events have no cascade (actor_user_id is ON DELETE SET NULL), so
  // remove them explicitly before the invoices/users they reference.
  if (createdInvoiceIds.length) {
    await db
      .delete(billingAuditEvents)
      .where(inArray(billingAuditEvents.entityId, createdInvoiceIds));
  }
  await db
    .delete(billingAuditEvents)
    .where(inArray(billingAuditEvents.actorUserId, createdUserIds));
  // Invoices cascade-delete their approvals, anomalies and adjustments.
  if (createdInvoiceIds.length) {
    await db.delete(wholesaleInvoices).where(inArray(wholesaleInvoices.id, createdInvoiceIds));
  }
  await db.delete(users).where(inArray(users.id, createdUserIds));
});

// ---------------------------------------------------------------------------
// 1. Anomaly flags must be cleared before approval (boolean-cast workaround)
// ---------------------------------------------------------------------------

describe("anomaly gate (neon-http boolean read)", () => {
  it("blocks approval while an anomaly is unresolved, then allows it once cleared", async () => {
    const invoiceId = await createInvoice();
    const flagId = await addUnresolvedAnomaly(invoiceId);

    // The unresolved flag must be visible to the gate. If the boolean
    // workaround were removed this count would still be 1 (every boolean reads
    // false → !resolved is true), so this assertion alone does not catch the
    // regression — the "clears" assertion below does.
    const before = await loadInvoiceReviewState(invoiceId);
    assert.equal(before!.unresolvedAnomalyCount, 1);

    await assert.rejects(
      () => recordApproval({ invoiceId, reviewerRole: "finance", decision: "approved", actor: financeActor() }),
      (err: unknown) => {
        assert.ok(err instanceof BillingReviewError);
        assert.equal((err as { status: number }).status, 409);
        assert.match((err as Error).message, /anomaly flag/i);
        return true;
      },
    );

    // Resolve the flag, then the same approval must succeed. This is the
    // load-bearing assertion for the boolean workaround: if `resolved` is read
    // raw it stays false forever and this approval would keep throwing.
    await resolveAnomaly({ invoiceId, flagId, actor: financeActor() });
    const cleared = await loadInvoiceReviewState(invoiceId);
    assert.equal(cleared!.unresolvedAnomalyCount, 0);

    const state = await recordApproval({
      invoiceId,
      reviewerRole: "finance",
      decision: "approved",
      actor: financeActor(),
    });
    assert.equal(state.financeDecision, "approved");
    assert.equal(state.unresolvedAnomalyCount, 0);
  });
});

// ---------------------------------------------------------------------------
// 2 & 3. Dual approval before commit, then committed invoices are terminal
//        (timestamp-cast workaround)
// ---------------------------------------------------------------------------

describe("dual approval + commit (neon-http timestamp read)", () => {
  it("requires both reviewers, then locks the invoice after commit", async () => {
    const invoiceId = await createInvoice();

    // Only Finance has approved so far → commit must be refused.
    await recordApproval({ invoiceId, reviewerRole: "finance", decision: "approved", actor: financeActor() });
    await assert.rejects(
      () => commitInvoice({ invoiceId, actor: financeActor() }),
      (err: unknown) => {
        assert.ok(err instanceof BillingReviewError);
        assert.equal((err as { status: number }).status, 409);
        assert.match((err as Error).message, /both finance and revenue assurance/i);
        return true;
      },
    );

    // Revenue Assurance (a DIFFERENT user) approves → now commit is allowed.
    const approved = await recordApproval({
      invoiceId,
      reviewerRole: "rev_assurance",
      decision: "approved",
      actor: revActor(),
    });
    assert.equal(approved.bothApproved, true);
    assert.equal(approved.canCommit, true);

    // committed_at must come back as a VALID Date. This is the load-bearing
    // assertion for the timestamp workaround: a plain `db.select()` reads this
    // column as an `Invalid Date` (still `instanceof Date` and still truthy, so
    // a weaker check would pass), so we require a real, non-NaN timestamp that
    // only the `committed_at::text` cast in `fetchCommittedAt` can produce.
    const committed = await commitInvoice({ invoiceId, actor: financeActor() });
    assertValidDate(committed.invoice.committedAt, "committed_at after commit");
    assert.equal(committed.derivedStatus, "COMMITTED");

    // Re-load from scratch: committed_at must survive a fresh neon-http read.
    const reloaded = await loadInvoiceReviewState(invoiceId);
    assertValidDate(reloaded!.invoice.committedAt, "committed_at on reload");
    assert.equal(reloaded!.derivedStatus, "COMMITTED");
    assert.equal(reloaded!.canCommit, false);

    // A committed invoice is terminal: no re-approval and no re-commit.
    await assert.rejects(
      () => recordApproval({ invoiceId, reviewerRole: "finance", decision: "approved", actor: financeActor() }),
      (err: unknown) => {
        assert.ok(err instanceof BillingReviewError);
        assert.equal((err as { status: number }).status, 409);
        assert.match((err as Error).message, /already committed/i);
        return true;
      },
    );
    await assert.rejects(
      () => commitInvoice({ invoiceId, actor: revActor() }),
      (err: unknown) => {
        assert.ok(err instanceof BillingReviewError);
        assert.equal((err as { status: number }).status, 409);
        assert.match((err as Error).message, /already committed/i);
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// 4. Over-threshold adjustment stays pending until a different approver decides
// ---------------------------------------------------------------------------

describe("over-threshold adjustment dual approval", () => {
  it("stays pending, blocks commit, and clears only when a different approver decides", async () => {
    const invoiceId = await createInvoice();
    const amount = ADJUSTMENT_DUAL_APPROVAL_THRESHOLD_CENTS + 1; // strictly over threshold

    const { adjustment, state } = await applyAdjustment({
      invoiceId,
      adjustmentType: "manual_override",
      reasonCode: "AUDIT_TRUE_UP",
      amountCents: amount,
      actor: financeActor(),
    });
    // `status` is text (read correctly) and is the value the commit gate
    // actually keys on. We deliberately do NOT assert on the returned
    // `requiresDualApproval` boolean — that column is read straight back
    // through neon-http (no cast), so it is one of the values the driver bug
    // misreads as `false`; the service never gates on it, only on `status`.
    assert.equal(adjustment.status, "pending");
    assert.equal(state.pendingAdjustmentCount, 1);

    // Get both review approvals on the invoice so the ONLY thing left blocking
    // commit is the pending adjustment.
    await recordApproval({ invoiceId, reviewerRole: "finance", decision: "approved", actor: financeActor() });
    await recordApproval({ invoiceId, reviewerRole: "rev_assurance", decision: "approved", actor: revActor() });

    await assert.rejects(
      () => commitInvoice({ invoiceId, actor: financeActor() }),
      (err: unknown) => {
        assert.ok(err instanceof BillingReviewError);
        assert.equal((err as { status: number }).status, 409);
        assert.match((err as Error).message, /pending dual-approval adjustment/i);
        return true;
      },
    );

    // The proposer cannot also approve their own over-threshold adjustment.
    await assert.rejects(
      () => decideAdjustment({ adjustmentId: adjustment.id, decision: "approved", actor: financeActor() }),
      (err: unknown) => {
        assert.ok(err instanceof BillingReviewError);
        assert.equal((err as { status: number }).status, 409);
        assert.match((err as Error).message, /different reviewer/i);
        return true;
      },
    );

    // A different approver clears it → applied, pending count drops, commit ok.
    const decided = await decideAdjustment({
      adjustmentId: adjustment.id,
      decision: "approved",
      actor: revActor(),
    });
    assert.equal(decided.adjustment.status, "applied");
    assert.equal(decided.state.pendingAdjustmentCount, 0);

    const ready = await loadInvoiceReviewState(invoiceId);
    assert.equal(ready!.canCommit, true);

    const committed = await commitInvoice({ invoiceId, actor: revActor() });
    assert.equal(committed.derivedStatus, "COMMITTED");
    // The applied adjustment must be reflected in the invoice total.
    assert.equal(committed.invoice.totalCents, 100_000 + amount);
  });
});

void sql;
