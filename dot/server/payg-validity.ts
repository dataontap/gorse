import type { Express, Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { DEFAULT_TEMPLATE_UID, GLOBAL_PAYG_ID, GLOBAL_PAYG_SECONDS, type PaygValidity } from '@shared/global-templates';
import { userPlanBody } from './oxio-client';
import { getEffectiveRole, requireAdmin } from './middleware/auth';

export function unrestrictedCatalog(req: Request) {
  const access = (req as any).brandAccess;
  const role = getEffectiveRole(req);
  return req.isAuthenticated() && !req.session.viewAsRole && access?.scoped === false &&
    access.realRole === role && (role === 'admin' || role === 'owner');
}

// Only reviewed carrier documentation belongs here. Neither a plan ID allowlist
// nor wizard fields establish the limits of a particular product revision.
type Proof = { customizableParentId: string; binding: string; source: string; unit: string; start: string;
  maximum: number; validFrom: number; validUntil: number; approvedSeconds: number };
const reviewed: readonly Proof[] = [];
const seconds = z.number().int().positive().max(2147483647); // PostgreSQL integer, not carrier maximum
const draftSchema = z.object({binding:z.string(), duration:z.literal('Custom'), customDuration:z.literal(GLOBAL_PAYG_SECONDS)}).strict();
const draftSource = 'local-draft-only';
const proposal = z.object({ binding:z.string(), source:z.string(), selection:z.enum(['maximum','custom']), seconds }).strict();

export async function validityRevision(client: PoolClient, environment: string, verifiedId: boolean,
  actor: string, input?: unknown, proofs = reviewed, draftOnly = false): Promise<PaygValidity> {
  // Lock both source rows through the append. Include their complete persisted
  // definitions in the evidence key so even edits without version bumps invalidate it.
  const {rows} = await client.query(`SELECT t.plan_data AS data,t.is_global,p.version,
    p.plan_identifier,p.is_global AS global_plan,p.duration,p.custom_duration,
    p.general_data_amount,p.general_data_unit,p.voice_type,p.sms_type,p.voice_minutes,p.sms_count,p.plan_class,p.recurrence,
    encode(sha256(convert_to(jsonb_build_array($3::text,to_jsonb(t),to_jsonb(p))::text,'UTF8')),'hex') AS binding
    FROM templates t CROSS JOIN plans p WHERE t.template_uid=$1 AND p.id=$2 FOR SHARE`,
    [DEFAULT_TEMPLATE_UID, GLOBAL_PAYG_ID, environment]);
  const row = rows.length === 1 ? rows[0] : null;
  const data = row?.data;
  const current = data?.duration === 'Custom' ? `${data.customDuration} seconds` : data?.duration ?? 'Unavailable';
  const result: PaygValidity = { current, environment, version:row?.version ?? null, binding:row?.binding ?? '',
    maximum:null, source:null, saved:null, reason:null, editable:false, draft:null, carrierRequest:null };
  const now = Date.now();
  const matches = proofs.filter(p => p.binding === row?.binding && p.validFrom <= now && now < p.validUntil);
  const proof = matches.length === 1 ? matches[0] : null;
  result.editable = !!(row?.is_global && row.global_plan && row.version && row.plan_identifier === 'PLAN-PAYG-GLOBAL-001' &&
    data?.oxioPlanId === GLOBAL_PAYG_ID && data.planClass === 'Base' && row.plan_class === 'Base' &&
    data.recurrence === 'PayAsYouGo' && row.recurrence === 'PayAsYouGo' &&
    data.generalDataAmount === 10 && row.general_data_amount === 10 && data.generalDataUnit === 'GB' && row.general_data_unit === 'GB' &&
    data.voiceType === 'NoVoice' && row.voice_type === 'NoVoice' && data.smsType === 'NoSMS' && row.sms_type === 'NoSMS' &&
    [row.voice_minutes,row.sms_count,data.voiceMinutes,data.smsCount].every(v => v == null || v === 0 || v === '0') &&
    data.duration === row.duration && (data.duration !== 'Custom' || data.customDuration === row.custom_duration));
  if (result.editable) result.carrierRequest = userPlanBody(data.oxioPlanId, GLOBAL_PAYG_SECONDS);
  if (!result.editable) {
    result.reason = 'Check the fixed 10 GB Global PAYG data-only plan and its global template. Both must match before editing.';
  } else if (!verifiedId) {
    result.reason = 'Carrier mapping unavailable in this environment. Only a local draft can be saved.';
  } else if (!proof?.source.trim() || proof.customizableParentId !== GLOBAL_PAYG_ID || proof.source === draftSource || proof.start !== 'activation' || proof.unit !== 'seconds' || !seconds.safeParse(proof.maximum).success) {
    result.reason = 'Confirm this plan ID supports parent-plan customization, the maximum in seconds and a start at activation.';
  } else {
    result.maximum = proof.maximum;
    result.source = proof.source;
    if (proof.approvedSeconds !== GLOBAL_PAYG_SECONDS || proof.maximum < GLOBAL_PAYG_SECONDS)
      result.reason = 'Verify support and approval for exactly 315,360,000 seconds. No shorter duration will be substituted.';
  }
  // PATCH stores intent only. It cannot supply proof, mark a revision verified,
  // update a published row, or alter a subscriber's entitlement.
  if (draftOnly) {
    const draft = draftSchema.safeParse(input);
    if (!result.editable || !draft.success || draft.data.binding !== result.binding)
      throw new InvalidValidity('Reload the 10 GB plan and submit Custom validity of exactly 315360000 seconds.');
    await client.query(`INSERT INTO dot_payg_validity_revisions(binding,source,selection,seconds,actor_id)
      VALUES($1,$2,'custom',$3,$4)`,[result.binding,draftSource,draft.data.customDuration,actor]);
  } else if (input !== undefined) {
    const parsed = proposal.safeParse(input);
    if (!proof || result.reason || !parsed.success || parsed.data.binding !== result.binding || parsed.data.source !== result.source ||
        parsed.data.seconds !== proof?.approvedSeconds || parsed.data.seconds > proof.maximum ||
        (parsed.data.selection === 'maximum' && parsed.data.seconds !== proof.maximum)) {
      throw new InvalidValidity(result.reason ?? 'Select the approved duration and reload the current evidence.');
    }
    await client.query(`INSERT INTO dot_payg_validity_revisions(binding,source,selection,seconds,actor_id)
      VALUES($1,$2,$3,$4,$5)`,[result.binding,result.source,parsed.data.selection,parsed.data.seconds,actor]);
  }
  if (result.editable) {
    const {rows:[draft]} = await client.query(`SELECT seconds FROM dot_payg_validity_revisions
      WHERE binding=$1 AND source=$2 ORDER BY id DESC LIMIT 1`,[result.binding,draftSource]);
    if (draft) result.draft = {duration:'Custom',customDuration:draft.seconds};
  }
  if (!result.reason && proof) {
    const {rows:[last]} = await client.query(`SELECT selection,seconds FROM dot_payg_validity_revisions
      WHERE binding=$1 AND source=$2 ORDER BY id DESC LIMIT 1`,[result.binding,result.source]);
    if (last?.seconds === proof.approvedSeconds && (last.selection !== 'maximum' || last.seconds === proof.maximum)) result.saved = last;
  }
  return result;
}
class InvalidValidity extends Error {}

export function registerPaygValidity(app: Express) {
  app.route('/api/admin/global-payg/validity').get(requireAdmin, handle).patch(requireAdmin, handle).post(requireAdmin, handle);
  async function handle(req: Request, res: import('express').Response) {
    res.set('Cache-Control','private, no-store');
    if (!unrestrictedCatalog(req)) return res.status(403).json({error:'Unrestricted Owner or Admin required.'});
    try {
      const {sessionPool} = await import('@shared/db');
      const {getOxioConfig} = await import('./oxio-client');
      const {isVerifiedOxioPlanId} = await import('./oxio-plan-attach');
      const client = await sessionPool.connect();
      try {
        await client.query('BEGIN');
        const state = await validityRevision(client,getOxioConfig().environment,isVerifiedOxioPlanId(GLOBAL_PAYG_ID),
          req.user!.id,req.method === 'GET' ? undefined : req.body ?? null, reviewed, req.method === 'PATCH');
        await client.query('COMMIT');
        res.json(state);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    } catch (error) {
      if (error instanceof InvalidValidity) return res.status(409).json({error:error.message});
      res.status(503).json({error:'Unable to check the current plan revision. Retry before staging.'});
    }
  }
}
