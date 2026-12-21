// Task #444: Partner Billing invoice review + override service.
//
// Shared logic for the finance / revenue-assurance dual-approval workflow.
// Used by both the HTTP routes (server/routes-billing.ts) and the AI
// `approve_invoice` write-tool so the separation-of-duties rules live in one
// place:
//   * Finance and Revenue Assurance each record a parallel approve/reject on a
//     draft invoice. Neither side's decision is revealed to the other until
//     both have submitted (blind review).
//   * Both roles must approve before an invoice can be committed.
//   * Anomaly flags must be cleared before an approve decision is accepted.
//   * Credits / promotions / manual overrides are applied immediately when
//     small, but require a second, distinct approver above a threshold.

import { randomUUID } from "crypto";
import { db } from "@shared/db";
import { and, eq, desc, sql } from "drizzle-orm";
import {
  wholesaleInvoices,
  wholesaleInvoiceLineItems,
  billingInvoiceApprovals,
  billingAnomalyFlags,
  billingAdjustments,
  billingAuditEvents,
  type WholesaleInvoice,
  type WholesaleInvoiceLineItem,
  type BillingInvoiceApproval,
  type BillingAnomalyFlag,
  type BillingAdjustment,
} from "@shared/schema";

// Manual overrides at or above this absolute amount require a second approver.
export const ADJUSTMENT_DUAL_APPROVAL_THRESHOLD_CENTS = 50_000; // $500.00

export const REVIEWER_ROLES = ["finance", "rev_assurance"] as const;
export type ReviewerRole = (typeof REVIEWER_ROLES)[number];

export const ADJUSTMENT_TYPES = ["credit", "promotion", "manual_override"] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export type Decision = "approved" | "rejected";

// Statuses an invoice can derive into from its approvals + commit state.
export type DerivedInvoiceStatus =
  | "DRAFT"
  | "IN_REVIEW"
  | "APPROVED"
  | "REJECTED"
  | "COMMITTED";

export class BillingReviewError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "BillingReviewError";
    this.status = status;
  }
}

export interface InvoiceReviewState {
  invoice: WholesaleInvoice;
  lineItems: WholesaleInvoiceLineItem[];
  approvals: BillingInvoiceApproval[];
  anomalies: BillingAnomalyFlag[];
  adjustments: BillingAdjustment[];
  unresolvedAnomalyCount: number;
  pendingAdjustmentCount: number;
  // Latest decision per reviewer role (append-only table; newest wins).
  financeApproval: BillingInvoiceApproval | null;
  revAssuranceApproval: BillingInvoiceApproval | null;
  financeDecision: Decision | null;
  revAssuranceDecision: Decision | null;
  bothApproved: boolean;
  anyRejected: boolean;
  derivedStatus: DerivedInvoiceStatus;
  canCommit: boolean;
}

function latestByRole(
  approvals: BillingInvoiceApproval[],
  role: ReviewerRole,
): BillingInvoiceApproval | null {
  // approvals are ordered newest-first by the caller.
  for (const a of approvals) {
    if (a.reviewerRole === role) return a;
  }
  return null;
}

// neon-http (0.10.x) misparses boolean *values*, returning `false` for every
// boolean column regardless of the stored value (e.g. `SELECT true` → false),
// while the underlying Postgres value and any server-side `WHERE bool = true`
// comparison are correct. The codebase works around this by casting in SQL
// (see the many `::int` reads). `resolved` gates the whole approval flow, so we
// must read it via an int cast rather than trusting the driver's boolean.
async function fetchAnomalies(invoiceId: string): Promise<BillingAnomalyFlag[]> {
  const res: any = await db.execute(sql`
    SELECT id, invoice_id, flag_type, severity, metric,
           (resolved)::int AS resolved_int, created_at
    FROM billing_anomaly_flags
    WHERE invoice_id = ${invoiceId}
    ORDER BY created_at DESC
  `);
  const rows: any[] = Array.isArray(res) ? res : (res?.rows ?? []);
  return rows.map((r) => {
    let metric = r.metric ?? null;
    if (typeof metric === "string") {
      try {
        metric = JSON.parse(metric);
      } catch {
        /* leave as-is */
      }
    }
    return {
      id: r.id,
      invoiceId: r.invoice_id,
      flagType: r.flag_type,
      severity: r.severity,
      metric,
      resolved: Number(r.resolved_int) === 1,
      createdAt: r.created_at ? new Date(r.created_at) : null,
    } as BillingAnomalyFlag;
  });
}

// Same neon-http parsing bug as booleans: timestamp *values* come back `null`
// regardless of what is stored (even `SELECT NOW()` → null), while a `::text`
// cast is correct. `committedAt` gates the commit guard, the COMMITTED derived
// status, and the blind-review reveal, so it must be read via a text cast.
async function fetchCommittedAt(invoiceId: string): Promise<Date | null> {
  const res: any = await db.execute(sql`
    SELECT committed_at::text AS committed_at_text
    FROM wholesale_invoices
    WHERE id = ${invoiceId}
  `);
  const rows: any[] = Array.isArray(res) ? res : (res?.rows ?? []);
  const text = rows[0]?.committed_at_text;
  return text ? new Date(text.replace(" ", "T") + "Z") : null;
}

export async function loadInvoiceReviewState(
  invoiceId: string,
): Promise<InvoiceReviewState | null> {
  const [invoice] = await db
    .select()
    .from(wholesaleInvoices)
    .where(eq(wholesaleInvoices.id, invoiceId));
  if (!invoice) return null;

  // Patch the timestamp the workflow gates on (neon-http reads it as null).
  invoice.committedAt = await fetchCommittedAt(invoiceId);

  const [lineItems, approvals, anomalies, adjustments] = await Promise.all([
    db
      .select()
      .from(wholesaleInvoiceLineItems)
      .where(eq(wholesaleInvoiceLineItems.invoiceId, invoiceId))
      .orderBy(wholesaleInvoiceLineItems.sortOrder),
    db
      .select()
      .from(billingInvoiceApprovals)
      .where(eq(billingInvoiceApprovals.invoiceId, invoiceId))
      .orderBy(desc(billingInvoiceApprovals.decidedAt)),
    fetchAnomalies(invoiceId),
    db
      .select()
      .from(billingAdjustments)
      .where(eq(billingAdjustments.invoiceId, invoiceId))
      .orderBy(desc(billingAdjustments.createdAt)),
  ]);

  const financeApproval = latestByRole(approvals, "finance");
  const revAssuranceApproval = latestByRole(approvals, "rev_assurance");
  const financeDecision = (financeApproval?.decision as Decision | undefined) ?? null;
  const revAssuranceDecision =
    (revAssuranceApproval?.decision as Decision | undefined) ?? null;

  const unresolvedAnomalyCount = anomalies.filter((a) => !a.resolved).length;
  const pendingAdjustmentCount = adjustments.filter((a) => a.status === "pending").length;

  const bothApproved =
    financeDecision === "approved" && revAssuranceDecision === "approved";
  const anyRejected =
    financeDecision === "rejected" || revAssuranceDecision === "rejected";

  let derivedStatus: DerivedInvoiceStatus;
  if (invoice.committedAt) {
    derivedStatus = "COMMITTED";
  } else if (anyRejected) {
    derivedStatus = "REJECTED";
  } else if (bothApproved) {
    derivedStatus = "APPROVED";
  } else if (financeDecision || revAssuranceDecision) {
    derivedStatus = "IN_REVIEW";
  } else {
    derivedStatus = "DRAFT";
  }

  const canCommit =
    derivedStatus === "APPROVED" &&
    unresolvedAnomalyCount === 0 &&
    pendingAdjustmentCount === 0 &&
    !invoice.committedAt;

  return {
    invoice,
    lineItems,
    approvals,
    anomalies,
    adjustments,
    unresolvedAnomalyCount,
    pendingAdjustmentCount,
    financeApproval,
    revAssuranceApproval,
    financeDecision,
    revAssuranceDecision,
    bothApproved,
    anyRejected,
    derivedStatus,
    canCommit,
  };
}

export async function writeBillingAudit(
  actorUserId: string | null,
  actorRole: string | null,
  billingRole: string | null,
  eventType: string,
  entityType: string,
  entityId: string | null,
  detail: Record<string, unknown>,
): Promise<void> {
  try {
    await db.insert(billingAuditEvents).values({
      actorUserId,
      actorRole,
      billingRole,
      eventType,
      entityType,
      entityId: entityId ?? undefined,
      detail,
    });
  } catch (err) {
    console.error("[billing-review] audit write failed:", err);
  }
}

async function syncInvoiceStatus(invoiceId: string): Promise<InvoiceReviewState> {
  const state = await loadInvoiceReviewState(invoiceId);
  if (!state) throw new BillingReviewError("Invoice not found", 404);
  // Never overwrite a terminal/committed status with a derived review state.
  if (!state.invoice.committedAt && state.invoice.status !== state.derivedStatus) {
    await db
      .update(wholesaleInvoices)
      .set({ status: state.derivedStatus, updatedAt: new Date() })
      .where(eq(wholesaleInvoices.id, invoiceId));
    state.invoice.status = state.derivedStatus;
  }
  return state;
}

export interface ActorMeta {
  userId: string | null;
  actorRole: string | null;
  billingRoles: string[];
  isOwner: boolean;
  // Administrators (owner or admin) administer the review queue and therefore
  // see the full, un-masked review state. Owners are also exempt from the
  // separation-of-duties *action* gate (god-mode); plain admins are not — they
  // can only act on a side whose billing role they actually hold.
  isAdmin: boolean;
}

// Owners hold all billing roles (god-mode); everyone else must carry the
// specific reviewer role assignment to act on its behalf.
export function assertReviewerRole(actor: ActorMeta, reviewerRole: ReviewerRole): void {
  if (actor.isOwner) return;
  if (!actor.billingRoles.includes(reviewerRole)) {
    throw new BillingReviewError(
      `This action requires the ${reviewerRole === "finance" ? "Finance" : "Revenue Assurance"} billing role.`,
      403,
    );
  }
}

export async function recordApproval(params: {
  invoiceId: string;
  reviewerRole: ReviewerRole;
  decision: Decision;
  reason?: string | null;
  actor: ActorMeta;
}): Promise<InvoiceReviewState> {
  const { invoiceId, reviewerRole, decision, reason, actor } = params;
  if (!REVIEWER_ROLES.includes(reviewerRole)) {
    throw new BillingReviewError("reviewerRole must be finance or rev_assurance");
  }
  if (decision !== "approved" && decision !== "rejected") {
    throw new BillingReviewError("decision must be approved or rejected");
  }
  assertReviewerRole(actor, reviewerRole);

  const state = await loadInvoiceReviewState(invoiceId);
  if (!state) throw new BillingReviewError("Invoice not found", 404);
  if (state.invoice.committedAt) {
    throw new BillingReviewError("Invoice is already committed and cannot be re-reviewed", 409);
  }
  if (decision === "approved" && state.unresolvedAnomalyCount > 0) {
    throw new BillingReviewError(
      `Cannot approve: ${state.unresolvedAnomalyCount} anomaly flag(s) must be cleared first.`,
      409,
    );
  }

  // Separation of duties: a non-owner cannot single-handedly satisfy both
  // sides of the review. Owners (god-mode) are exempt so the flow stays
  // testable, but the audit trail still records the actor for each side.
  if (decision === "approved" && !actor.isOwner) {
    const counterpart =
      reviewerRole === "finance" ? state.revAssuranceApproval : state.financeApproval;
    if (
      counterpart &&
      counterpart.decision === "approved" &&
      counterpart.reviewerUserId &&
      counterpart.reviewerUserId === actor.userId
    ) {
      throw new BillingReviewError(
        "Separation of duties: the same reviewer cannot approve both Finance and Revenue Assurance.",
        409,
      );
    }
  }

  await db.insert(billingInvoiceApprovals).values({
    invoiceId,
    reviewerRole,
    reviewerUserId: actor.userId ?? undefined,
    decision,
    reason: reason ?? undefined,
  });

  const next = await syncInvoiceStatus(invoiceId);
  await writeBillingAudit(
    actor.userId,
    actor.actorRole,
    reviewerRole,
    decision === "approved" ? "billing_invoice.approved" : "billing_invoice.rejected",
    "invoice",
    invoiceId,
    { reviewerRole, decision, reason: reason ?? null, derivedStatus: next.derivedStatus },
  );
  return next;
}

export async function resolveAnomaly(params: {
  invoiceId: string;
  flagId: string;
  actor: ActorMeta;
}): Promise<InvoiceReviewState> {
  const { invoiceId, flagId, actor } = params;
  const [flag] = await db
    .select()
    .from(billingAnomalyFlags)
    .where(
      and(
        eq(billingAnomalyFlags.id, flagId),
        eq(billingAnomalyFlags.invoiceId, invoiceId),
      ),
    );
  if (!flag) throw new BillingReviewError("Anomaly flag not found", 404);
  if (!flag.resolved) {
    await db
      .update(billingAnomalyFlags)
      .set({ resolved: true })
      .where(eq(billingAnomalyFlags.id, flagId));
    await writeBillingAudit(
      actor.userId,
      actor.actorRole,
      null,
      "billing_anomaly.resolved",
      "anomaly_flag",
      flagId,
      { invoiceId, flagType: flag.flagType, severity: flag.severity },
    );
  }
  const state = await loadInvoiceReviewState(invoiceId);
  if (!state) throw new BillingReviewError("Invoice not found", 404);
  return state;
}

async function recomputeAdjustmentTotals(invoiceId: string): Promise<void> {
  const state = await loadInvoiceReviewState(invoiceId);
  if (!state) return;
  const adjustmentsCents = state.adjustments
    .filter((a) => a.status === "applied")
    .reduce((sum, a) => sum + (a.amountCents ?? 0), 0);
  const totalCents = (state.invoice.subtotalCents ?? 0) + adjustmentsCents;
  await db
    .update(wholesaleInvoices)
    .set({ adjustmentsCents, totalCents, updatedAt: new Date() })
    .where(eq(wholesaleInvoices.id, invoiceId));
}

export async function applyAdjustment(params: {
  invoiceId: string;
  adjustmentType: AdjustmentType;
  reasonCode: string;
  amountCents: number;
  note?: string | null;
  actor: ActorMeta;
}): Promise<{ adjustment: BillingAdjustment; state: InvoiceReviewState }> {
  const { invoiceId, adjustmentType, reasonCode, amountCents, note, actor } = params;
  if (!ADJUSTMENT_TYPES.includes(adjustmentType)) {
    throw new BillingReviewError("adjustmentType must be credit, promotion, or manual_override");
  }
  if (!reasonCode || !reasonCode.trim()) {
    throw new BillingReviewError("A reason code is required for every adjustment");
  }
  if (!Number.isFinite(amountCents) || !Number.isInteger(amountCents)) {
    throw new BillingReviewError("amountCents must be a whole number of cents (negative = credit)");
  }
  if (amountCents === 0) {
    throw new BillingReviewError("Adjustment amount cannot be zero");
  }

  const state = await loadInvoiceReviewState(invoiceId);
  if (!state) throw new BillingReviewError("Invoice not found", 404);
  if (state.invoice.committedAt) {
    throw new BillingReviewError("Invoice is already committed; adjust via a credit memo instead", 409);
  }

  const requiresDualApproval =
    Math.abs(amountCents) >= ADJUSTMENT_DUAL_APPROVAL_THRESHOLD_CENTS;
  const status = requiresDualApproval ? "pending" : "applied";

  // Generate the id ourselves so we can re-fetch deterministically: neon-http
  // intermittently returns an empty `.returning()` even when the row persisted.
  const adjustmentId = randomUUID();
  await db
    .insert(billingAdjustments)
    .values({
      id: adjustmentId,
      invoiceId,
      adjustmentType,
      reasonCode: reasonCode.trim(),
      amountCents,
      note: note?.trim() || undefined,
      requiresDualApproval,
      status,
      appliedByUserId: actor.userId ?? undefined,
    });
  const [adjustment] = await db
    .select()
    .from(billingAdjustments)
    .where(eq(billingAdjustments.id, adjustmentId));
  if (!adjustment) throw new BillingReviewError("Failed to persist adjustment");

  if (status === "applied") {
    await recomputeAdjustmentTotals(invoiceId);
  }

  await writeBillingAudit(
    actor.userId,
    actor.actorRole,
    null,
    requiresDualApproval ? "billing_adjustment.proposed" : "billing_adjustment.applied",
    "adjustment",
    adjustment.id,
    { invoiceId, adjustmentType, amountCents, reasonCode, requiresDualApproval, status },
  );

  const next = await loadInvoiceReviewState(invoiceId);
  return { adjustment, state: next! };
}

export async function decideAdjustment(params: {
  adjustmentId: string;
  decision: Decision;
  actor: ActorMeta;
}): Promise<{ adjustment: BillingAdjustment; state: InvoiceReviewState }> {
  const { adjustmentId, decision, actor } = params;
  if (decision !== "approved" && decision !== "rejected") {
    throw new BillingReviewError("decision must be approved or rejected");
  }
  const [adjustment] = await db
    .select()
    .from(billingAdjustments)
    .where(eq(billingAdjustments.id, adjustmentId));
  if (!adjustment) throw new BillingReviewError("Adjustment not found", 404);
  if (adjustment.status !== "pending") {
    throw new BillingReviewError(`Adjustment is already ${adjustment.status}`, 409);
  }
  // Separation of duties: the second approver must be a different person than
  // the one who proposed the adjustment (owners exempt for testability).
  if (
    !actor.isOwner &&
    adjustment.appliedByUserId &&
    adjustment.appliedByUserId === actor.userId
  ) {
    throw new BillingReviewError(
      "Separation of duties: a dual-approval adjustment must be approved by a different reviewer.",
      409,
    );
  }

  const newStatus = decision === "approved" ? "applied" : "rejected";
  await db
    .update(billingAdjustments)
    .set({
      status: newStatus,
      approvedByUserId: actor.userId ?? undefined,
      approvedAt: new Date(),
    })
    .where(eq(billingAdjustments.id, adjustmentId));
  // Re-fetch rather than trust `.returning()` (neon-http may return []).
  const [updated] = await db
    .select()
    .from(billingAdjustments)
    .where(eq(billingAdjustments.id, adjustmentId));
  if (!updated) throw new BillingReviewError("Failed to persist adjustment decision");

  if (newStatus === "applied") {
    await recomputeAdjustmentTotals(adjustment.invoiceId);
  }

  await writeBillingAudit(
    actor.userId,
    actor.actorRole,
    null,
    decision === "approved" ? "billing_adjustment.approved" : "billing_adjustment.rejected",
    "adjustment",
    adjustmentId,
    { invoiceId: adjustment.invoiceId, decision, amountCents: adjustment.amountCents },
  );

  const state = await loadInvoiceReviewState(adjustment.invoiceId);
  return { adjustment: updated, state: state! };
}

export async function commitInvoice(params: {
  invoiceId: string;
  actor: ActorMeta;
}): Promise<InvoiceReviewState> {
  const { invoiceId, actor } = params;
  const state = await loadInvoiceReviewState(invoiceId);
  if (!state) throw new BillingReviewError("Invoice not found", 404);
  if (state.invoice.committedAt) {
    throw new BillingReviewError("Invoice is already committed", 409);
  }
  if (!state.bothApproved) {
    throw new BillingReviewError(
      "Both Finance and Revenue Assurance must approve before commit.",
      409,
    );
  }
  if (state.unresolvedAnomalyCount > 0) {
    throw new BillingReviewError("Clear all anomaly flags before committing.", 409);
  }
  if (state.pendingAdjustmentCount > 0) {
    throw new BillingReviewError(
      "Resolve all pending dual-approval adjustments before committing.",
      409,
    );
  }

  await db
    .update(wholesaleInvoices)
    .set({ status: "COMMITTED", committedAt: new Date(), updatedAt: new Date() })
    .where(eq(wholesaleInvoices.id, invoiceId));

  await writeBillingAudit(
    actor.userId,
    actor.actorRole,
    null,
    "billing_invoice.committed",
    "invoice",
    invoiceId,
    { totalCents: state.invoice.totalCents },
  );

  const next = await loadInvoiceReviewState(invoiceId);
  return next!;
}

// Build the blind-review view of approvals for a given viewer. Until the
// viewer has recorded their own side's decision, the counterpart's decision is
// hidden (blind review). Owners/admins administering the queue see everything.
export function blindApprovalView(
  state: InvoiceReviewState,
  viewer: ActorMeta,
): {
  finance: { decided: boolean; decision: Decision | null; reason: string | null; hidden: boolean };
  revAssurance: { decided: boolean; decision: Decision | null; reason: string | null; hidden: boolean };
} {
  // Administrators (owner or admin) administer the queue and always see the
  // full, un-masked review state. Blind review only applies to plain reviewers.
  const viewerIsReviewer = !viewer.isOwner && !viewer.isAdmin;
  const viewerHasFinance = viewer.billingRoles.includes("finance");
  const viewerHasRevAssurance = viewer.billingRoles.includes("rev_assurance");

  function side(
    role: ReviewerRole,
    approval: BillingInvoiceApproval | null,
    viewerHoldsThisRole: boolean,
  ) {
    const decided = !!approval;
    // Reveal once committed/both-submitted, or to owners/admins, or to the
    // reviewer who holds this very role. Otherwise blind until the viewer has
    // recorded their own counterpart decision.
    let hidden = false;
    if (viewerIsReviewer && !viewerHoldsThisRole) {
      const viewerOwnDecided = viewerHasFinance
        ? !!state.financeApproval
        : viewerHasRevAssurance
          ? !!state.revAssuranceApproval
          : false;
      const fullyDecided = !!state.financeApproval && !!state.revAssuranceApproval;
      hidden = decided && !viewerOwnDecided && !fullyDecided && !state.invoice.committedAt;
    }
    return {
      decided,
      decision: hidden ? null : ((approval?.decision as Decision | undefined) ?? null),
      reason: hidden ? null : (approval?.reason ?? null),
      hidden,
    };
  }

  return {
    finance: side("finance", state.financeApproval, viewerHasFinance),
    revAssurance: side("rev_assurance", state.revAssuranceApproval, viewerHasRevAssurance),
  };
}
