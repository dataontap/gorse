import type {Express} from 'express';
import {rateLimit} from 'express-rate-limit';
import {sessionPool as pool} from '@shared/db';
import {clerkIssuer,linkVerifiedIdentity,loadVerifiedClerkProfile,type VerifiedClerkProfile} from '../clerk-auth';
import {isRecoveryMode} from '../recovery-mode';
import {live} from './stripe';
import {paymentReversed,revokeIfReversed} from './access';

// The order reference is not a credential. Bind only after a fresh Clerk read,
// explicit action and the same admission checks as normal first sign-in.
export async function claimOrder(id:string,profile:VerifiedClerkProfile,reversed=paymentReversed){
  if(isRecoveryMode())return false;
  const issuer=clerkIssuer();
  const {rows:[found]}=await pool.query(`SELECT o.* FROM dot_acp_orders o JOIN dot_guest_customers g ON g.id=o.guest_id
    WHERE o.live=$1 AND o.id=$2 AND g.email=$3 AND o.paid_at IS NOT NULL AND o.revoked_at IS NULL
      AND (o.guest_subject IS NULL OR o.guest_subject=$4)`,[live,id,profile.email,profile.clerkUserId]);
  if(!found)return false;
  if(await revokeIfReversed(found,reversed))return false;
  const {userId}=await linkVerifiedIdentity(profile,{issuer});
  const {rowCount}=await pool.query(`WITH claimed AS (
    UPDATE dot_acp_orders o SET user_id=u.id,guest_subject=a.subject
      FROM users u JOIN auth_identities a ON a.user_id=u.id,dot_guest_customers g
      WHERE o.id=$1 AND o.live=$2 AND g.id=o.guest_id AND g.email=$3 AND o.revoked_at IS NULL
      AND a.subject=$4 AND a.issuer=$5 AND a.provider='clerk' AND a.revoked_at IS NULL
      AND u.id=$6 AND u.enabled AND lower(u.email)=$3 AND lower(a.verified_email)=$3
      AND (o.guest_subject IS NULL OR (o.guest_subject=$4 AND o.user_id=u.id)) RETURNING o.id,o.user_id
    ), credited AS (
      UPDATE dot_rewards r SET user_id=c.user_id FROM claimed c WHERE r.order_key='acp:'||c.id AND r.user_id IS NULL AND r.state='waiting'
    ) SELECT id FROM claimed`,[id,live,profile.email,profile.clerkUserId,issuer,userId]);
  return rowCount===1;
}
export function claimRoutes(app:Express){
  app.post('/api/dot/claim-esim',rateLimit({windowMs:60000,limit:10}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const subject=(req as any).clerkAuth?.userId,id=req.body?.order_id;
    if(!subject)return res.sendStatus(401);
    if(!req.is('application/json')||req.body?.confirm!==true||typeof id!=='string'||!/^acp_cs_[a-f0-9]{24}$/.test(id))return res.sendStatus(400);
    try{
      const claimed=await claimOrder(id,await loadVerifiedClerkProfile(subject));
      return res.sendStatus(claimed?200:404);
    }catch{return res.sendStatus(503)}
  });
}
