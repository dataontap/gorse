import { z } from "zod";
import { sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import { CommunicationsError, readCommunications } from "./communications-policy-service";
import { communicationsSample } from "./communications-insights";

const resolutionSchema = z.object({
  decision: z.enum(["needs_context", "dismissed", "escalated"]),
  note: z.string().trim().min(1).max(1000), assignment: z.string().min(1).optional(),
}).strict();

async function reviewerOrg(actor: string, brand: string, tx: any = transactionDb) {
  const rows = await tx.execute(sql`
    SELECT b.organization_id FROM brands b
    JOIN communications_reviewers r ON r.organization_id=b.organization_id
    JOIN users u ON u.id=r.user_id
    WHERE b.id=${brand} AND r.user_id=${actor} AND u.enabled=true
  `);
  if (!rows.rows.length) throw new CommunicationsError(403, "Scoped compliance reviewer assignment required");
  return rows.rows[0].organization_id as string;
}

export async function submitSyntheticEvidence(user: string, subscriptionId: number, lineId: string) {
  const settings = await readCommunications(user, subscriptionId, lineId);
  if (!settings.reviewAvailable) throw new CommunicationsError(409, "Organization review requires a verified brand and organization.");
  const sample = communicationsSample();
  await transactionDb.execute(sql`
    INSERT INTO communications_review_evidence
      (user_id,subscription_id,line_id,brand_id,environment,evidence,reason,expires_at)
    VALUES (${user},${subscriptionId},${lineId},${settings.scope.brandId},${settings.scope.environment},
      ${JSON.stringify(sample)}::jsonb,
      'Subscriber-requested synthetic support escalation example; not live evidence or proof of misconduct',
      now()+(${settings.resolved.effective.compliance.retentionDays}::integer * interval '1 day'))
    ON CONFLICT (user_id,subscription_id,line_id,brand_id,environment,source_id) DO NOTHING
  `);
  return { synthetic: true, queued: true, notice: "A labelled synthetic example was queued for human review. No live communication was collected." };
}

export async function evidenceQueue(actor: string) {
  // Delete expired synthetic content unless held. Preserve audited decisions
  // separately without content or phone numbers; no live data ever ingested.
  await transactionDb.execute(sql`
    UPDATE communications_review_evidence SET evidence='{}'::jsonb
    WHERE expires_at<=now() AND NOT legal_hold AND evidence<>'{}'::jsonb
      AND brand_id IN (SELECT b.id FROM brands b JOIN communications_reviewers r ON r.organization_id=b.organization_id WHERE r.user_id=${actor})
  `);
  const rows = await transactionDb.execute(sql`
    SELECT e.id,e.state,e.assignment,e.reason,e.evidence,e.legal_hold AS "legalHold",
      e.expires_at::text AS "expiresAt",e.resolution,e.reviewed_by AS "reviewedBy",
      jsonb_build_object('subscriptionId',e.subscription_id,'lineId',e.line_id,'brandId',e.brand_id,'environment',e.environment) AS scope,
      b.organization_id AS "organizationId"
    FROM communications_review_evidence e JOIN brands b ON b.id=e.brand_id
    JOIN communications_reviewers r ON r.organization_id=b.organization_id
    JOIN users u ON u.id=r.user_id
    WHERE r.user_id=${actor} AND u.enabled=true AND (e.expires_at>now() OR e.legal_hold)
    ORDER BY e.created_at DESC LIMIT 100
  `);
  for (const org of new Set(rows.rows.map((r: any) => r.organizationId))) {
    await transactionDb.execute(sql`
      INSERT INTO communications_review_audit (organization_id,actor_id,action)
      VALUES (${org},${actor},'synthetic_evidence_reveal')
    `);
  }
  return rows.rows;
}

export async function resolveEvidence(actor: string, id: string, raw: unknown) {
  const input = resolutionSchema.parse(raw);
  await transactionDb.transaction(async tx => {
    const rows = await tx.execute(sql`SELECT * FROM communications_review_evidence WHERE id=${id} FOR UPDATE`);
    const row = rows.rows[0] as any;
    if (!row) throw new CommunicationsError(404, "Evidence unavailable");
    const org = await reviewerOrg(actor, row.brand_id, tx);
    if (row.state !== "open" && row.state !== "needs_context") throw new CommunicationsError(409, "Evidence has already been resolved");
    if (input.assignment) {
      const assigned = await tx.execute(sql`SELECT user_id FROM communications_reviewers WHERE organization_id=${org} AND user_id=${input.assignment}`);
      if (!assigned.rows.length) throw new CommunicationsError(403, "Assignment is outside reviewer scope");
    }
    await tx.execute(sql`
      UPDATE communications_review_evidence SET state=${input.decision},resolution=${input.note},
        assignment=${input.assignment ?? actor},reviewed_by=${actor} WHERE id=${id}
    `);
    await tx.execute(sql`
      INSERT INTO communications_review_audit (organization_id,actor_id,action,note)
      VALUES (${org},${actor},'synthetic_evidence_human_resolution',${input.note})
    `);
  });
  return { saved: true, notice: "Human disposition recorded. No blocking, disciplinary or legal action was taken." };
}
export async function evidenceLifecycle(actor: string, id: string, action: "hold" | "release" | "delete", reason: string) {
  await transactionDb.transaction(async tx => {
    const rows = await tx.execute(sql`SELECT * FROM communications_review_evidence WHERE id=${id} FOR UPDATE`);
    const row = rows.rows[0] as any;
    if (!row) throw new CommunicationsError(404, "Evidence unavailable");
    const org = await reviewerOrg(actor, row.brand_id, tx);
    if (action === "delete" && row.legal_hold) throw new CommunicationsError(409, "Evidence is subject to a legal hold");
    if (action === "delete") await tx.execute(sql`UPDATE communications_review_evidence SET evidence='{}'::jsonb,expires_at=now() WHERE id=${id}`);
    else await tx.execute(sql`UPDATE communications_review_evidence SET legal_hold=${action === "hold"} WHERE id=${id}`);
    await tx.execute(sql`
      INSERT INTO communications_review_audit (organization_id,actor_id,action,note)
      VALUES (${org},${actor},${`synthetic_evidence_${action}`},${reason})
    `);
  });
  return { saved: true, synthetic: true };
}
