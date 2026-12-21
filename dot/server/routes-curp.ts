// CURP self-service lookup + admin CURP management (Task #413).
//
// Mexican telecom regulation ties wireless lines to a person's CURP. This
// router powers two surfaces:
//   1. Self-service (`requireCurp`): a chat-like CURP + name lookup that
//      returns the lines registered to that CURP. Line details (phone/ICCID)
//      are CPNI-masked until the caller acknowledges CPNI for that record in
//      this session (30-min TTL, mirrors the assistant flow). The caller can
//      then file a line-deactivation REQUEST — no real Dot line is terminated.
//   2. Admin (`requireAdmin`): browse CURP records + their lines and
//      approve/reject deactivation requests.
//
// CURP is validated by FORMAT ONLY (see shared/curp.ts). Every lookup is
// written to the activity log. PII (phone numbers, names) must never leak onto
// public routes — this whole router is auth-gated.

import { Router } from "express";
import type { Request } from "express";
import { db } from "@shared/db";
import {
  curpRecords,
  curpLines,
  curpDeactivationRequests,
} from "@shared/schema";
import { eq, and, desc, sql } from "drizzle-orm";
import { requireCurp, requireAdmin } from "./middleware/auth";
import { isValidCurp, normalizeCurp, CURP_FORMAT_MESSAGE } from "@shared/curp";
import { logUserActivity } from "./middleware/activity-logger";
import { maskPhone, maskName } from "./ai-assistant-user-lookup";
import { notifyOperational, notifyUser } from "./notification-targeting";

export const curpRouter = Router();
export const adminCurpRouter = Router();

const ACK_TTL_MS = 30 * 60 * 1000;

function getUserId(req: Request): string {
  return (req.user as any)?.id;
}

// ---------------------------------------------------------------------------
// CPNI ack — session-scoped per (actor, curpRecordId)
// ---------------------------------------------------------------------------
interface CurpAckMap {
  [recordId: string]: number; // expiry (ms since epoch)
}
interface CurpSession {
  curpCpniAck?: CurpAckMap;
}
function readAckMap(req: Request): CurpAckMap {
  const session = req.session as unknown as CurpSession | undefined;
  if (!session) return {};
  if (!session.curpCpniAck) session.curpCpniAck = {};
  return session.curpCpniAck;
}
function isCurpCpniAckValid(req: Request, recordId: string): boolean {
  const map = readAckMap(req);
  const exp = map[recordId];
  if (!exp) return false;
  if (exp < Date.now()) {
    delete map[recordId];
    return false;
  }
  return true;
}
function setCurpCpniAck(req: Request, recordId: string): number {
  const map = readAckMap(req);
  const expiresAt = Date.now() + ACK_TTL_MS;
  map[recordId] = expiresAt;
  return expiresAt;
}

// ---------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------
function maskIccid(iccid: string | null | undefined): string | null {
  if (!iccid) return null;
  const s = iccid.replace(/\s+/g, "");
  if (s.length <= 4) return "••••";
  return `${"•".repeat(Math.max(s.length - 4, 4))}${s.slice(-4)}`;
}

type LineRow = typeof curpLines.$inferSelect;

function serializeLine(line: LineRow, reveal: boolean) {
  return {
    id: line.id,
    lineStatus: line.lineStatus,
    planName: line.planName,
    country: line.country,
    phoneNumber: reveal ? line.phoneNumber : maskPhone(line.phoneNumber),
    iccid: reveal ? line.iccid : maskIccid(line.iccid),
  };
}

// ===========================================================================
// Self-service routes (requireCurp)
// ===========================================================================
curpRouter.use(requireCurp);

// POST /api/curp/lookup — { curp, name? }
curpRouter.post("/lookup", async (req, res) => {
  try {
    const userId = getUserId(req);
    const rawCurp = req.body?.curp;
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const curp = normalizeCurp(rawCurp);

    if (!isValidCurp(curp)) {
      void logUserActivity(
        userId,
        "curp_lookup_invalid",
        "curp",
        "CURP lookup rejected — invalid format",
        req,
        "curp",
        null,
        { hasName: !!name },
      );
      return res.status(400).json({ message: CURP_FORMAT_MESSAGE });
    }

    // Name is REQUIRED — CURP+name is the identity baseline for revealing any
    // CPNI-protected line metadata. A CURP-only lookup must never return a
    // recordId or line details.
    if (!name) {
      return res.status(400).json({
        message: "A name is required to look up lines for a CURP.",
      });
    }

    const record = await db.query.curpRecords.findFirst({
      where: eq(curpRecords.curp, curp),
    });

    // Name cross-check — case-insensitive contains. Both the full match and a
    // per-token match are accepted, but a clear mismatch refuses to reveal.
    let nameMatches = false;
    if (record) {
      const known = `${record.fullName || ""} ${record.firstName || ""} ${record.lastName || ""}`
        .toLowerCase();
      const needle = name.toLowerCase();
      nameMatches =
        known.includes(needle) ||
        needle.split(/\s+/).some((part: string) => part.length > 1 && known.includes(part));
    }

    // Activity log every search (do not store the raw CURP — log a masked tail).
    void logUserActivity(
      userId,
      "curp_lookup",
      "curp",
      `CURP self-service lookup (…${curp.slice(-4)})`,
      req,
      "curp_record",
      record?.id ?? null,
      { found: !!record, hasName: !!name, nameMatch: nameMatches },
    );

    // Indistinguishable response for "no such CURP" and "name mismatch" so an
    // attacker cannot enumerate which CURPs exist by probing names.
    if (!record || !nameMatches) {
      return res.json({
        found: false,
        message: "No wireless lines match that CURP and name.",
      });
    }

    const lines = await db.query.curpLines.findMany({
      where: eq(curpLines.curpRecordId, record.id),
      orderBy: [desc(curpLines.createdAt)],
    });

    const reveal = isCurpCpniAckValid(req, record.id);
    return res.json({
      found: true,
      recordId: record.id,
      holderName: maskName(record.firstName, record.lastName, record.fullName),
      needsCpniAck: !reveal,
      revealed: reveal,
      lineCount: lines.length,
      lines: lines.map((l) => serializeLine(l, reveal)),
    });
  } catch (err) {
    console.error("[curp] lookup failed:", err);
    res.status(500).json({ message: "CURP lookup failed" });
  }
});

// POST /api/curp/cpni-ack — { recordId }
curpRouter.post("/cpni-ack", async (req, res) => {
  try {
    const userId = getUserId(req);
    const recordId = req.body?.recordId;
    if (!recordId || typeof recordId !== "string") {
      return res.status(400).json({ message: "recordId is required" });
    }
    const record = await db.query.curpRecords.findFirst({
      where: eq(curpRecords.id, recordId),
    });
    if (!record) {
      return res.status(404).json({ message: "CURP record not found" });
    }
    const expiresAt = setCurpCpniAck(req, recordId);
    void logUserActivity(
      userId,
      "curp_cpni_ack",
      "curp",
      `CPNI acknowledged for CURP record (…${record.curp.slice(-4)})`,
      req,
      "curp_record",
      recordId,
      null,
    );
    const lines = await db.query.curpLines.findMany({
      where: eq(curpLines.curpRecordId, recordId),
      orderBy: [desc(curpLines.createdAt)],
    });
    res.json({
      recordId,
      revealed: true,
      expiresAt,
      lines: lines.map((l) => serializeLine(l, true)),
    });
  } catch (err) {
    console.error("[curp] cpni-ack failed:", err);
    res.status(500).json({ message: "Failed to acknowledge CPNI" });
  }
});

// POST /api/curp/deactivation-requests — { lineId, reason? }
curpRouter.post("/deactivation-requests", async (req, res) => {
  try {
    const userId = getUserId(req);
    const lineId = req.body?.lineId;
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : null;
    if (!lineId || typeof lineId !== "string") {
      return res.status(400).json({ message: "lineId is required" });
    }
    const line = await db.query.curpLines.findFirst({
      where: eq(curpLines.id, lineId),
    });
    if (!line) {
      return res.status(404).json({ message: "Line not found" });
    }
    // Require an acknowledged CPNI session for this record before allowing a
    // deactivation request — same gate as revealing the line details.
    if (!isCurpCpniAckValid(req, line.curpRecordId)) {
      return res.status(403).json({ message: "Please acknowledge CPNI before requesting a deactivation." });
    }
    // Block duplicate open requests for the same line.
    const existing = await db.query.curpDeactivationRequests.findFirst({
      where: and(
        eq(curpDeactivationRequests.curpLineId, lineId),
        eq(curpDeactivationRequests.status, "pending"),
      ),
    });
    if (existing) {
      return res.status(409).json({ message: "A deactivation request for this line is already pending." });
    }

    await db.insert(curpDeactivationRequests).values({
      curpLineId: lineId,
      curpRecordId: line.curpRecordId,
      requestedByUserId: userId,
      reason,
      status: "pending",
    });
    // Re-fetch (neon-http empty RETURNING gotcha — don't trust [0]).
    const created = await db.query.curpDeactivationRequests.findFirst({
      where: and(
        eq(curpDeactivationRequests.curpLineId, lineId),
        eq(curpDeactivationRequests.status, "pending"),
      ),
      orderBy: [desc(curpDeactivationRequests.createdAt)],
    });

    await db
      .update(curpLines)
      .set({ lineStatus: "deactivation_requested", updatedAt: new Date() })
      .where(eq(curpLines.id, lineId));

    void logUserActivity(
      userId,
      "curp_deactivation_requested",
      "curp",
      `Requested deactivation of a line (…${line.phoneNumber?.slice(-2) ?? "??"})`,
      req,
      "curp_line",
      lineId,
      { reason },
    );

    // Operational notice to Owners/Admins so they can review.
    void notifyOperational({
      category: "curp_deactivation",
      title: "CURP line deactivation requested",
      message: "A subscriber requested a wireless line deactivation via CURP self-service.",
      icon: "IdCard",
      metadata: { link: "/admin/curp-management", lineId },
    });

    res.status(201).json({
      id: created?.id,
      status: "pending",
      message: "Your deactivation request was submitted for review.",
    });
  } catch (err) {
    console.error("[curp] deactivation request failed:", err);
    res.status(500).json({ message: "Failed to submit deactivation request" });
  }
});

// ===========================================================================
// Admin routes (requireAdmin) — mounted under /api/admin/curp
// ===========================================================================
adminCurpRouter.use(requireAdmin);

// GET /api/admin/curp/records — records with line counts
adminCurpRouter.get("/records", async (_req, res) => {
  try {
    const records = await db.query.curpRecords.findMany({
      orderBy: [desc(curpRecords.createdAt)],
    });
    const counts = await db
      .select({
        curpRecordId: curpLines.curpRecordId,
        total: sql<number>`count(*)::int`,
      })
      .from(curpLines)
      .groupBy(curpLines.curpRecordId);
    const countMap = new Map(counts.map((c) => [c.curpRecordId, c.total]));
    res.json(
      records.map((r) => ({
        ...r,
        lineCount: countMap.get(r.id) ?? 0,
      })),
    );
  } catch (err) {
    console.error("[curp] admin records failed:", err);
    res.status(500).json({ message: "Failed to load CURP records" });
  }
});

// GET /api/admin/curp/records/:id — record + its lines (full, admin-gated)
adminCurpRouter.get("/records/:id", async (req, res) => {
  try {
    const record = await db.query.curpRecords.findFirst({
      where: eq(curpRecords.id, req.params.id),
    });
    if (!record) {
      return res.status(404).json({ message: "CURP record not found" });
    }
    const lines = await db.query.curpLines.findMany({
      where: eq(curpLines.curpRecordId, record.id),
      orderBy: [desc(curpLines.createdAt)],
    });
    res.json({ record, lines });
  } catch (err) {
    console.error("[curp] admin record detail failed:", err);
    res.status(500).json({ message: "Failed to load CURP record" });
  }
});

// GET /api/admin/curp/deactivation-requests?status=pending
adminCurpRouter.get("/deactivation-requests", async (req, res) => {
  try {
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const requests = await db.query.curpDeactivationRequests.findMany({
      where: status ? eq(curpDeactivationRequests.status, status) : undefined,
      orderBy: [desc(curpDeactivationRequests.createdAt)],
    });
    // Enrich with line + record info for the table.
    const enriched = await Promise.all(
      requests.map(async (r) => {
        const line = await db.query.curpLines.findFirst({
          where: eq(curpLines.id, r.curpLineId),
        });
        const record = await db.query.curpRecords.findFirst({
          where: eq(curpRecords.id, r.curpRecordId),
        });
        return {
          ...r,
          phoneNumber: line?.phoneNumber ?? null,
          planName: line?.planName ?? null,
          lineStatus: line?.lineStatus ?? null,
          curp: record?.curp ?? null,
          holderName:
            record?.fullName ||
            [record?.firstName, record?.lastName].filter(Boolean).join(" ") ||
            null,
        };
      }),
    );
    res.json(enriched);
  } catch (err) {
    console.error("[curp] admin deactivation list failed:", err);
    res.status(500).json({ message: "Failed to load deactivation requests" });
  }
});

async function reviewRequest(
  req: Request,
  res: any,
  decision: "approved" | "rejected",
) {
  const userId = getUserId(req);
  const id = req.params.id;
  const note = typeof req.body?.note === "string" ? req.body.note.trim() : null;
  const request = await db.query.curpDeactivationRequests.findFirst({
    where: eq(curpDeactivationRequests.id, id),
  });
  if (!request) {
    return res.status(404).json({ message: "Deactivation request not found" });
  }
  if (request.status !== "pending") {
    return res.status(409).json({ message: "This request has already been reviewed." });
  }
  await db
    .update(curpDeactivationRequests)
    .set({
      status: decision,
      reviewedByUserId: userId,
      reviewNote: note,
      reviewedAt: new Date(),
    })
    .where(eq(curpDeactivationRequests.id, id));

  // Reflect the decision on the line. Approve = mark deactivated (request/approve
  // only — no real Dot termination). Reject = restore to active.
  await db
    .update(curpLines)
    .set({
      lineStatus: decision === "approved" ? "deactivated" : "active",
      updatedAt: new Date(),
    })
    .where(eq(curpLines.id, request.curpLineId));

  void logUserActivity(
    userId,
    decision === "approved" ? "curp_deactivation_approved" : "curp_deactivation_rejected",
    "curp",
    `Deactivation request ${decision}`,
    req,
    "curp_deactivation_request",
    id,
    { note },
  );

  // Notify the requester (personal account notice).
  void notifyUser(request.requestedByUserId, {
    category: "curp_deactivation",
    title:
      decision === "approved"
        ? "Line deactivation approved"
        : "Line deactivation declined",
    message:
      decision === "approved"
        ? "Your wireless line deactivation request was approved."
        : "Your wireless line deactivation request was declined.",
    icon: "IdCard",
  });

  res.json({ id, status: decision });
}

// POST /api/admin/curp/deactivation-requests/:id/approve
adminCurpRouter.post("/deactivation-requests/:id/approve", async (req, res) => {
  try {
    await reviewRequest(req, res, "approved");
  } catch (err) {
    console.error("[curp] approve failed:", err);
    res.status(500).json({ message: "Failed to approve request" });
  }
});

// POST /api/admin/curp/deactivation-requests/:id/reject
adminCurpRouter.post("/deactivation-requests/:id/reject", async (req, res) => {
  try {
    await reviewRequest(req, res, "rejected");
  } catch (err) {
    console.error("[curp] reject failed:", err);
    res.status(500).json({ message: "Failed to reject request" });
  }
});
