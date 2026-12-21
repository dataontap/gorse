// Task #442: Partner Billing API (Phase 1 — foundation).
//
// Read-only listing endpoints over the wholesale billing tables plus the
// functional billing-role assignment endpoints. The billing-run / invoice
// mutation surface is intentionally NOT implemented here — Phase 1 ships no
// calculation engine. Write actions exposed to the AI agent are
// confirmation-gated stubs in server/ai-tools.
//
// All routes are mounted under /api/admin/billing and gated by
// requireBillingRole (owner god-mode, admin, or an assigned billing role).

import { randomUUID } from "crypto";
import { Router, type Request, type Response } from "express";
import { db } from "@shared/db";
import { sql, eq, desc, and } from "drizzle-orm";
import {
  billingModels,
  billingSpecs,
  rateTables,
  billingRuns,
  wholesaleInvoices,
  billingAnomalyFlags,
  billingAuditEvents,
  billingRoleAssignments,
  insertBillingRoleAssignmentSchema,
  insertBillingSpecSchema,
  insertRateTableSchema,
  BILLING_ROLES,
} from "@shared/schema";
import {
  requireBillingRole,
  getEffectiveRole,
  getBillingRoles,
} from "./middleware/auth";
import {
  loadInvoiceReviewState,
  recordApproval,
  resolveAnomaly,
  applyAdjustment,
  decideAdjustment,
  commitInvoice,
  blindApprovalView,
  BillingReviewError,
  ADJUSTMENT_DUAL_APPROVAL_THRESHOLD_CENTS,
  type ActorMeta,
  type ReviewerRole,
  type Decision,
  type AdjustmentType,
} from "./billing-review";

export const billingRouter = Router();

// Every billing route requires staff/owner billing access.
billingRouter.use(requireBillingRole());

async function writeAudit(
  req: Request,
  eventType: string,
  entityType: string,
  entityId: string | null,
  detail: Record<string, unknown>,
): Promise<void> {
  try {
    const actorUserId = (req.user as any)?.id ?? null;
    const actorRole = getEffectiveRole(req) ?? null;
    await db.insert(billingAuditEvents).values({
      actorUserId,
      actorRole,
      eventType,
      entityType,
      entityId: entityId ?? undefined,
      detail,
    });
  } catch (err) {
    console.error("[billing] audit write failed:", err);
  }
}

// ---------------------------------------------------------------------------
// Identity / capability
// ---------------------------------------------------------------------------

// What billing capabilities does the current caller have? Drives the UI.
billingRouter.get("/me", async (req: Request, res: Response) => {
  const role = getEffectiveRole(req) ?? null;
  const billingRoles = await getBillingRoles(req);
  const isAdmin = role === "admin" || role === "owner";
  res.json({
    role,
    billingRoles,
    isAdmin,
    canManageRoles: isAdmin,
    // Authoring specs / rate tables requires admin/owner or the ops_admin
    // billing role. Read-only billing roles (e.g. engineering) cannot write.
    canWrite: isAdmin || billingRoles.includes("ops_admin"),
  });
});

// ---------------------------------------------------------------------------
// Model registry (M01–M11)
// ---------------------------------------------------------------------------

billingRouter.get("/models", async (_req: Request, res: Response) => {
  try {
    const rows = await db.select().from(billingModels).orderBy(billingModels.code);
    res.json(rows);
  } catch (err) {
    console.error("[billing] list models failed:", err);
    res.status(500).json({ message: "Failed to load billing models" });
  }
});

// ---------------------------------------------------------------------------
// Billing roles
// ---------------------------------------------------------------------------

billingRouter.get("/roles", async (_req: Request, res: Response) => {
  try {
    // Join users so the UI can show who holds each billing role.
    const result = await db.execute(sql`
      SELECT a.id, a.user_id AS "userId", a.billing_role AS "billingRole",
             a.assigned_by_user_id AS "assignedByUserId", a.created_at AS "createdAt",
             u.email AS "userEmail", u.name AS "userName", u.role AS "userRole"
        FROM billing_role_assignments a
        LEFT JOIN users u ON u.id = a.user_id
       ORDER BY a.created_at DESC
    `);
    res.json((result as any).rows ?? []);
  } catch (err) {
    console.error("[billing] list roles failed:", err);
    res.status(500).json({ message: "Failed to load billing roles" });
  }
});

// Available billing-role definitions (for the assignment dropdown).
billingRouter.get("/roles/catalog", (_req: Request, res: Response) => {
  res.json(BILLING_ROLES.map((code) => ({ code })));
});

// Assign a billing role to a user. Admin/owner only.
billingRouter.post("/roles", async (req: Request, res: Response) => {
  const role = getEffectiveRole(req);
  if (role !== "admin" && role !== "owner") {
    return res.status(403).json({ message: "Only admins can assign billing roles" });
  }
  const parsed = insertBillingRoleAssignmentSchema
    .pick({ userId: true, billingRole: true })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid assignment", errors: parsed.error.flatten() });
  }
  try {
    const assignedByUserId = (req.user as any)?.id ?? null;
    const [row] = await db
      .insert(billingRoleAssignments)
      .values({ ...parsed.data, assignedByUserId })
      .onConflictDoNothing()
      .returning();
    // onConflictDoNothing returns [] when the (user, role) pair already exists.
    if (!row) {
      const existing = await db
        .select()
        .from(billingRoleAssignments)
        .where(
          and(
            eq(billingRoleAssignments.userId, parsed.data.userId),
            eq(billingRoleAssignments.billingRole, parsed.data.billingRole),
          ),
        );
      return res.status(200).json(existing[0] ?? null);
    }
    await writeAudit(req, "billing_role.assigned", "role_assignment", row.id, {
      userId: parsed.data.userId,
      billingRole: parsed.data.billingRole,
    });
    res.status(201).json(row);
  } catch (err) {
    console.error("[billing] assign role failed:", err);
    res.status(500).json({ message: "Failed to assign billing role" });
  }
});

// Revoke a billing-role assignment. Admin/owner only.
billingRouter.delete("/roles/:id", async (req: Request, res: Response) => {
  const role = getEffectiveRole(req);
  if (role !== "admin" && role !== "owner") {
    return res.status(403).json({ message: "Only admins can revoke billing roles" });
  }
  try {
    const [row] = await db
      .delete(billingRoleAssignments)
      .where(eq(billingRoleAssignments.id, req.params.id))
      .returning();
    if (!row) return res.status(404).json({ message: "Assignment not found" });
    await writeAudit(req, "billing_role.revoked", "role_assignment", row.id, {
      userId: row.userId,
      billingRole: row.billingRole,
    });
    res.json({ ok: true });
  } catch (err) {
    console.error("[billing] revoke role failed:", err);
    res.status(500).json({ message: "Failed to revoke billing role" });
  }
});

// ---------------------------------------------------------------------------
// Read-only listings (Phase 1 placeholders — tables start empty)
// ---------------------------------------------------------------------------

billingRouter.get("/runs", async (_req: Request, res: Response) => {
  try {
    const rows = await db.select().from(billingRuns).orderBy(desc(billingRuns.createdAt)).limit(100);
    res.json(rows);
  } catch (err) {
    console.error("[billing] list runs failed:", err);
    res.status(500).json({ message: "Failed to load billing runs" });
  }
});

billingRouter.get("/specs", async (_req: Request, res: Response) => {
  try {
    const rows = await db.select().from(billingSpecs).orderBy(desc(billingSpecs.createdAt)).limit(200);
    res.json(rows);
  } catch (err) {
    console.error("[billing] list specs failed:", err);
    res.status(500).json({ message: "Failed to load billing specs" });
  }
});

billingRouter.get("/rate-tables", async (_req: Request, res: Response) => {
  try {
    const rows = await db.select().from(rateTables).orderBy(desc(rateTables.createdAt)).limit(200);
    res.json(rows);
  } catch (err) {
    console.error("[billing] list rate tables failed:", err);
    res.status(500).json({ message: "Failed to load rate tables" });
  }
});

// ---------------------------------------------------------------------------
// Billing spec authoring (create / version / submit / approve / reject)
//
// Specs are immutable once they leave `draft`. Amendments create a new version
// (parentSpecId links the lineage); only drafts can be edited. Approval is a
// separation-of-duties gate: only an admin/owner can approve or reject a spec
// that has been submitted for review.
// ---------------------------------------------------------------------------

function isAdminOrOwner(req: Request): boolean {
  const role = getEffectiveRole(req);
  return role === "admin" || role === "owner";
}

// Editable fields when authoring a spec draft.
const specEditableSchema = insertBillingSpecSchema
  .pick({
    brandId: true,
    contractId: true,
    name: true,
    spec: true,
    amendmentPolicy: true,
    effectiveFrom: true,
    effectiveTo: true,
  })
  .partial({
    contractId: true,
    spec: true,
    amendmentPolicy: true,
    effectiveFrom: true,
    effectiveTo: true,
  });

// Create a brand new spec (version 1, draft).
billingRouter.post("/specs", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  const parsed = specEditableSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid billing spec", errors: parsed.error.flatten() });
  }
  if (!parsed.data.name?.trim()) {
    return res.status(400).json({ message: "A spec name is required" });
  }
  try {
    // neon-http's .returning() can come back empty even on a successful insert,
    // so generate the id up-front and re-fetch by it to return the row reliably.
    // Coerce empty-string FKs to null so the brand/contract FK constraints hold
    // (neon-http can otherwise store "" for an absent optional FK).
    const id = randomUUID();
    const { brandId, contractId, ...specRest } = parsed.data;
    await db.insert(billingSpecs).values({
      ...specRest,
      // Only include FK columns when set: neon-http coerces a param-null into ""
      // for varchar, which then violates the brand/contract FK. Omitting the key
      // lets the column default to SQL NULL instead.
      ...(brandId ? { brandId } : {}),
      ...(contractId ? { contractId } : {}),
      id,
      status: "draft",
      version: 1,
    });
    const [created] = await db.select().from(billingSpecs).where(eq(billingSpecs.id, id));
    await writeAudit(req, "billing_spec.created", "spec", id, {
      name: parsed.data.name,
      brandId: parsed.data.brandId ?? null,
    });
    res.status(201).json(created);
  } catch (err) {
    console.error("[billing] create spec failed:", err);
    res.status(500).json({ message: "Failed to create billing spec" });
  }
});

// Update a draft spec. Non-draft specs are immutable.
billingRouter.patch("/specs/:id", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  const parsed = specEditableSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid billing spec", errors: parsed.error.flatten() });
  }
  try {
    const [existing] = await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id));
    if (!existing) return res.status(404).json({ message: "Spec not found" });
    if (existing.status !== "draft") {
      return res.status(409).json({ message: "Only draft specs can be edited. Create a new version to amend." });
    }
    const patch: Record<string, unknown> = { ...parsed.data, updatedAt: new Date() };
    // neon-http coerces a param-null into "" for varchar, violating the FK; use
    // SQL NULL to actually clear an FK column.
    if ("brandId" in parsed.data) patch.brandId = parsed.data.brandId || sql`NULL`;
    if ("contractId" in parsed.data) patch.contractId = parsed.data.contractId || sql`NULL`;
    const [row] = await db
      .update(billingSpecs)
      .set(patch)
      .where(eq(billingSpecs.id, req.params.id))
      .returning();
    await writeAudit(req, "billing_spec.updated", "spec", req.params.id, { fields: Object.keys(parsed.data) });
    res.json(row ?? (await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id)))[0]);
  } catch (err) {
    console.error("[billing] update spec failed:", err);
    res.status(500).json({ message: "Failed to update billing spec" });
  }
});

// Submit a draft for review (draft -> pending_review).
billingRouter.post("/specs/:id/submit", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  try {
    const [existing] = await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id));
    if (!existing) return res.status(404).json({ message: "Spec not found" });
    if (existing.status !== "draft") {
      return res.status(409).json({ message: `Cannot submit a spec in status "${existing.status}"` });
    }
    const [row] = await db
      .update(billingSpecs)
      .set({ status: "pending_review", updatedAt: new Date() })
      .where(eq(billingSpecs.id, req.params.id))
      .returning();
    await writeAudit(req, "billing_spec.submitted", "spec", req.params.id, {});
    res.json(row ?? (await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id)))[0]);
  } catch (err) {
    console.error("[billing] submit spec failed:", err);
    res.status(500).json({ message: "Failed to submit billing spec" });
  }
});

// Approve a submitted spec (pending_review -> approved). Admin/owner only.
billingRouter.post("/specs/:id/approve", async (req: Request, res: Response) => {
  if (!isAdminOrOwner(req)) {
    return res.status(403).json({ message: "Only admins can approve billing specs" });
  }
  try {
    const [existing] = await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id));
    if (!existing) return res.status(404).json({ message: "Spec not found" });
    if (existing.status !== "pending_review") {
      return res.status(409).json({ message: `Only specs pending review can be approved (current: "${existing.status}")` });
    }
    const approvedByUserId = (req.user as any)?.id ?? null;
    const [row] = await db
      .update(billingSpecs)
      .set({ status: "approved", approvedByUserId, approvedAt: new Date(), updatedAt: new Date() })
      .where(eq(billingSpecs.id, req.params.id))
      .returning();
    await writeAudit(req, "billing_spec.approved", "spec", req.params.id, {});
    res.json(row ?? (await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id)))[0]);
  } catch (err) {
    console.error("[billing] approve spec failed:", err);
    res.status(500).json({ message: "Failed to approve billing spec" });
  }
});

// Reject a submitted spec (pending_review -> rejected). Admin/owner only.
billingRouter.post("/specs/:id/reject", async (req: Request, res: Response) => {
  if (!isAdminOrOwner(req)) {
    return res.status(403).json({ message: "Only admins can reject billing specs" });
  }
  try {
    const [existing] = await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id));
    if (!existing) return res.status(404).json({ message: "Spec not found" });
    if (existing.status !== "pending_review") {
      return res.status(409).json({ message: `Only specs pending review can be rejected (current: "${existing.status}")` });
    }
    const [row] = await db
      .update(billingSpecs)
      .set({ status: "rejected", updatedAt: new Date() })
      .where(eq(billingSpecs.id, req.params.id))
      .returning();
    await writeAudit(req, "billing_spec.rejected", "spec", req.params.id, {
      reason: typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : undefined,
    });
    res.json(row ?? (await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id)))[0]);
  } catch (err) {
    console.error("[billing] reject spec failed:", err);
    res.status(500).json({ message: "Failed to reject billing spec" });
  }
});

// Create a new draft version of an existing spec (amendment lineage).
billingRouter.post("/specs/:id/version", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  try {
    const [parent] = await db.select().from(billingSpecs).where(eq(billingSpecs.id, req.params.id));
    if (!parent) return res.status(404).json({ message: "Spec not found" });
    const id = randomUUID();
    await db.insert(billingSpecs).values({
      id,
      // Omit FK keys when unset — see create route: param-null becomes "" on neon-http.
      ...(parent.brandId ? { brandId: parent.brandId } : {}),
      ...(parent.contractId ? { contractId: parent.contractId } : {}),
      name: parent.name,
      spec: parent.spec,
      amendmentPolicy: parent.amendmentPolicy,
      effectiveFrom: parent.effectiveFrom,
      effectiveTo: parent.effectiveTo,
      status: "draft",
      version: (parent.version ?? 1) + 1,
      parentSpecId: parent.id,
    });
    const [created] = await db.select().from(billingSpecs).where(eq(billingSpecs.id, id));
    await writeAudit(req, "billing_spec.versioned", "spec", id, {
      parentSpecId: parent.id,
      version: created?.version ?? null,
    });
    res.status(201).json(created);
  } catch (err) {
    console.error("[billing] version spec failed:", err);
    res.status(500).json({ message: "Failed to version billing spec" });
  }
});

// ---------------------------------------------------------------------------
// Rate-table authoring (create / version / update / activate / archive)
//
// Drafts are editable; once `active` a table is immutable and a new version
// must be created to change rates. Specs reference a rate table by id.
// ---------------------------------------------------------------------------

const rateTableEditableSchema = insertRateTableSchema
  .pick({
    name: true,
    tableType: true,
    currency: true,
    rates: true,
    effectiveFrom: true,
    effectiveTo: true,
  })
  .partial({
    currency: true,
    rates: true,
    effectiveFrom: true,
    effectiveTo: true,
  });

billingRouter.post("/rate-tables", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  const parsed = rateTableEditableSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid rate table", errors: parsed.error.flatten() });
  }
  if (!parsed.data.name?.trim()) {
    return res.status(400).json({ message: "A rate table name is required" });
  }
  if (parsed.data.tableType !== "zone" && parsed.data.tableType !== "country") {
    return res.status(400).json({ message: 'tableType must be "zone" or "country"' });
  }
  try {
    const id = randomUUID();
    await db.insert(rateTables).values({ ...parsed.data, id, status: "draft", version: 1 });
    const [created] = await db.select().from(rateTables).where(eq(rateTables.id, id));
    await writeAudit(req, "rate_table.created", "rate_table", id, {
      name: parsed.data.name,
      tableType: parsed.data.tableType,
    });
    res.status(201).json(created);
  } catch (err) {
    console.error("[billing] create rate table failed:", err);
    res.status(500).json({ message: "Failed to create rate table" });
  }
});

billingRouter.patch("/rate-tables/:id", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  const parsed = rateTableEditableSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid rate table", errors: parsed.error.flatten() });
  }
  try {
    const [existing] = await db.select().from(rateTables).where(eq(rateTables.id, req.params.id));
    if (!existing) return res.status(404).json({ message: "Rate table not found" });
    if (existing.status !== "draft") {
      return res.status(409).json({ message: "Only draft rate tables can be edited. Create a new version to amend." });
    }
    const [row] = await db
      .update(rateTables)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(rateTables.id, req.params.id))
      .returning();
    await writeAudit(req, "rate_table.updated", "rate_table", req.params.id, { fields: Object.keys(parsed.data) });
    res.json(row ?? (await db.select().from(rateTables).where(eq(rateTables.id, req.params.id)))[0]);
  } catch (err) {
    console.error("[billing] update rate table failed:", err);
    res.status(500).json({ message: "Failed to update rate table" });
  }
});

// Activate a draft rate table (draft -> active).
billingRouter.post("/rate-tables/:id/activate", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  try {
    const [existing] = await db.select().from(rateTables).where(eq(rateTables.id, req.params.id));
    if (!existing) return res.status(404).json({ message: "Rate table not found" });
    if (existing.status !== "draft") {
      return res.status(409).json({ message: `Only draft rate tables can be activated (current: "${existing.status}")` });
    }
    const [row] = await db
      .update(rateTables)
      .set({ status: "active", updatedAt: new Date() })
      .where(eq(rateTables.id, req.params.id))
      .returning();
    await writeAudit(req, "rate_table.activated", "rate_table", req.params.id, {});
    res.json(row ?? (await db.select().from(rateTables).where(eq(rateTables.id, req.params.id)))[0]);
  } catch (err) {
    console.error("[billing] activate rate table failed:", err);
    res.status(500).json({ message: "Failed to activate rate table" });
  }
});

// Archive a rate table (-> archived).
billingRouter.post("/rate-tables/:id/archive", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  try {
    const [existing] = await db.select().from(rateTables).where(eq(rateTables.id, req.params.id));
    if (!existing) return res.status(404).json({ message: "Rate table not found" });
    if (existing.status === "archived") {
      return res.status(409).json({ message: "Rate table is already archived" });
    }
    const [row] = await db
      .update(rateTables)
      .set({ status: "archived", updatedAt: new Date() })
      .where(eq(rateTables.id, req.params.id))
      .returning();
    await writeAudit(req, "rate_table.archived", "rate_table", req.params.id, {});
    res.json(row ?? (await db.select().from(rateTables).where(eq(rateTables.id, req.params.id)))[0]);
  } catch (err) {
    console.error("[billing] archive rate table failed:", err);
    res.status(500).json({ message: "Failed to archive rate table" });
  }
});

// Create a new draft version of an existing rate table.
billingRouter.post("/rate-tables/:id/version", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  try {
    const [parent] = await db.select().from(rateTables).where(eq(rateTables.id, req.params.id));
    if (!parent) return res.status(404).json({ message: "Rate table not found" });
    const id = randomUUID();
    await db.insert(rateTables).values({
      id,
      name: parent.name,
      tableType: parent.tableType,
      currency: parent.currency,
      rates: parent.rates,
      status: "draft",
      version: (parent.version ?? 1) + 1,
      effectiveFrom: parent.effectiveFrom,
      effectiveTo: parent.effectiveTo,
    });
    const [created] = await db.select().from(rateTables).where(eq(rateTables.id, id));
    await writeAudit(req, "rate_table.versioned", "rate_table", id, {
      parentId: parent.id,
      version: created?.version ?? null,
    });
    res.status(201).json(created);
  } catch (err) {
    console.error("[billing] version rate table failed:", err);
    res.status(500).json({ message: "Failed to version rate table" });
  }
});

billingRouter.get("/invoices", async (_req: Request, res: Response) => {
  try {
    const rows = await db
      .select()
      .from(wholesaleInvoices)
      .orderBy(desc(wholesaleInvoices.createdAt))
      .limit(200);
    res.json(rows);
  } catch (err) {
    console.error("[billing] list invoices failed:", err);
    res.status(500).json({ message: "Failed to load invoices" });
  }
});

billingRouter.get("/anomalies", async (_req: Request, res: Response) => {
  try {
    const rows = await db
      .select()
      .from(billingAnomalyFlags)
      .orderBy(desc(billingAnomalyFlags.createdAt))
      .limit(200);
    res.json(rows);
  } catch (err) {
    console.error("[billing] list anomalies failed:", err);
    res.status(500).json({ message: "Failed to load anomaly flags" });
  }
});

billingRouter.get("/audit", async (_req: Request, res: Response) => {
  try {
    const rows = await db
      .select()
      .from(billingAuditEvents)
      .orderBy(desc(billingAuditEvents.createdAt))
      .limit(200);
    res.json(rows);
  } catch (err) {
    console.error("[billing] list audit failed:", err);
    res.status(500).json({ message: "Failed to load audit trail" });
  }
});

// ---------------------------------------------------------------------------
// Invoice review + override workflow (Task #444)
// ---------------------------------------------------------------------------

async function buildActorMeta(req: Request): Promise<ActorMeta> {
  const actorRole = getEffectiveRole(req) ?? null;
  const billingRoles = await getBillingRoles(req);
  return {
    userId: (req.user as any)?.id ?? null,
    actorRole,
    billingRoles,
    isOwner: actorRole === "owner",
    isAdmin: actorRole === "owner" || actorRole === "admin",
  };
}

function handleReviewError(err: unknown, res: Response, fallback: string): void {
  if (err instanceof BillingReviewError) {
    res.status(err.status).json({ message: err.message });
    return;
  }
  console.error(`[billing] ${fallback}:`, err);
  res.status(500).json({ message: fallback });
}

// Detail view for a single invoice: line items, anomalies, adjustments, and a
// blind-review-aware approvals summary plus the derived review state.
billingRouter.get("/invoices/:id", async (req: Request, res: Response) => {
  try {
    const state = await loadInvoiceReviewState(req.params.id);
    if (!state) return res.status(404).json({ message: "Invoice not found" });
    const actor = await buildActorMeta(req);
    const approvalView = blindApprovalView(state, actor);
    res.json({
      invoice: state.invoice,
      lineItems: state.lineItems,
      anomalies: state.anomalies,
      adjustments: state.adjustments,
      approvals: approvalView,
      review: {
        derivedStatus: state.derivedStatus,
        unresolvedAnomalyCount: state.unresolvedAnomalyCount,
        pendingAdjustmentCount: state.pendingAdjustmentCount,
        bothApproved: state.bothApproved,
        anyRejected: state.anyRejected,
        canCommit: state.canCommit,
        financeDecision: approvalView.finance.hidden ? null : state.financeDecision,
        revAssuranceDecision: approvalView.revAssurance.hidden ? null : state.revAssuranceDecision,
      },
      viewer: {
        billingRoles: actor.billingRoles,
        isOwner: actor.isOwner,
        isAdmin: actor.isAdmin,
        canActAsFinance: actor.isOwner || actor.billingRoles.includes("finance"),
        canActAsRevAssurance: actor.isOwner || actor.billingRoles.includes("rev_assurance"),
      },
      meta: { dualApprovalThresholdCents: ADJUSTMENT_DUAL_APPROVAL_THRESHOLD_CENTS },
    });
  } catch (err) {
    handleReviewError(err, res, "Failed to load invoice detail");
  }
});

// Record a finance / rev-assurance approve|reject decision (parallel review).
billingRouter.post("/invoices/:id/approvals", async (req: Request, res: Response) => {
  try {
    const actor = await buildActorMeta(req);
    const state = await recordApproval({
      invoiceId: req.params.id,
      reviewerRole: req.body?.reviewerRole as ReviewerRole,
      decision: req.body?.decision as Decision,
      reason: typeof req.body?.reason === "string" ? req.body.reason : null,
      actor,
    });
    res.json({
      ok: true,
      derivedStatus: state.derivedStatus,
      bothApproved: state.bothApproved,
      canCommit: state.canCommit,
    });
  } catch (err) {
    handleReviewError(err, res, "Failed to record approval");
  }
});

// Clear an anomaly flag so the invoice can be approved.
billingRouter.post("/invoices/:id/anomalies/:flagId/resolve", async (req: Request, res: Response) => {
  try {
    const actor = await buildActorMeta(req);
    const state = await resolveAnomaly({
      invoiceId: req.params.id,
      flagId: req.params.flagId,
      actor,
    });
    res.json({ ok: true, unresolvedAnomalyCount: state.unresolvedAnomalyCount });
  } catch (err) {
    handleReviewError(err, res, "Failed to resolve anomaly flag");
  }
});

// Apply a credit / promotion / manual override. Above the threshold the
// adjustment is recorded as pending and needs a second, distinct approver.
billingRouter.post("/invoices/:id/adjustments", async (req: Request, res: Response) => {
  try {
    const actor = await buildActorMeta(req);
    const { adjustment, state } = await applyAdjustment({
      invoiceId: req.params.id,
      adjustmentType: req.body?.adjustmentType as AdjustmentType,
      reasonCode: String(req.body?.reasonCode ?? ""),
      amountCents: Number(req.body?.amountCents),
      note: typeof req.body?.note === "string" ? req.body.note : null,
      actor,
    });
    res.status(201).json({
      ok: true,
      adjustment,
      pending: adjustment.status === "pending",
      adjustmentsCents: state.invoice.adjustmentsCents,
      totalCents: state.invoice.totalCents,
    });
  } catch (err) {
    handleReviewError(err, res, "Failed to apply adjustment");
  }
});

// Second-approver decision on a pending dual-approval adjustment.
billingRouter.post("/adjustments/:id/decision", async (req: Request, res: Response) => {
  try {
    const actor = await buildActorMeta(req);
    const { adjustment, state } = await decideAdjustment({
      adjustmentId: req.params.id,
      decision: req.body?.decision as Decision,
      actor,
    });
    res.json({
      ok: true,
      status: adjustment.status,
      adjustmentsCents: state.invoice.adjustmentsCents,
      totalCents: state.invoice.totalCents,
    });
  } catch (err) {
    handleReviewError(err, res, "Failed to decide adjustment");
  }
});

// Commit an invoice once both sides have approved and nothing is outstanding.
billingRouter.post("/invoices/:id/commit", async (req: Request, res: Response) => {
  try {
    const actor = await buildActorMeta(req);
    const state = await commitInvoice({ invoiceId: req.params.id, actor });
    res.json({ ok: true, status: state.invoice.status, committedAt: state.invoice.committedAt });
  } catch (err) {
    handleReviewError(err, res, "Failed to commit invoice");
  }
});

// ---------------------------------------------------------------------------
// Write surface — Phase 1 stubs. The calculation engine ships in a later
// phase; these return 501 so the UI/agent can wire the flow without
// pretending work happened.
// ---------------------------------------------------------------------------

billingRouter.post("/runs", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  await writeAudit(req, "billing_run.trigger_attempted", "run", null, { body: req.body ?? {} });
  res.status(501).json({
    message: "Billing run execution is not available yet. The calculation engine ships in a later phase.",
    phase: 1,
  });
});

billingRouter.post("/runs/simulate", requireBillingRole("ops_admin"), async (req: Request, res: Response) => {
  await writeAudit(req, "billing_run.simulate_attempted", "run", null, { body: req.body ?? {} });
  res.status(501).json({
    message: "Billing run simulation is not available yet. The calculation engine ships in a later phase.",
    phase: 1,
  });
});
