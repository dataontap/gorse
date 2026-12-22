import { sessionPool as pool } from '@shared/db';
import { live, productId } from './stripe';
import {getEndUser, getEndUserByEmail, getOxioConfig, provisionEndUser, resolveOxioBrandId} from '../oxio-client';
import {provisionOxioLine} from '../oxio-line-provisioning';

// Only synced Stripe data can move an order across the payment boundary.
export async function acceptPayments(){
  await pool.query(`UPDATE dot_esim_orders o SET state='paid',paid_at=now(),updated_at=now()
    FROM stripe.checkout_sessions s JOIN stripe.checkout_session_line_items l
      ON l.checkout_session=s.id AND l._account_id=s._account_id
    JOIN stripe.prices p ON p.id=l.price AND p._account_id=l._account_id
    WHERE o.session_id=s.id AND o.state='open' AND s.client_reference_id=o.id::text
      AND s.metadata->>'order_id'=o.id::text AND s.metadata->>'sku'='esim_beta'
      AND o.live=$1 AND s.livemode=o.live AND p.livemode=o.live AND s.mode='payment'
      AND s.status='complete' AND s.payment_status='paid' AND s.payment_intent IS NOT NULL
      AND s.currency='cad' AND s.amount_total=100 AND s.amount_subtotal=100
      AND l.price=o.price_id AND l.quantity=1 AND l.amount_total=100 AND l.currency='cad'
      AND p.product=$2 AND p.currency='cad' AND p.unit_amount=100 AND p.type='one_time'
      AND NOT EXISTS (SELECT 1 FROM stripe.checkout_session_line_items extra WHERE extra.checkout_session=s.id AND extra.id<>l.id)`,[live,productId]);
}
export function carrierReady(){
  const c=getOxioConfig();
  return live && process.env.DOT_LIVE_CHECKOUT==='enabled' && c.configured && c.usingProductionSecrets &&
    c.environment==='production' && c.baseUrl==='https://api.brandvno.com' && Boolean(process.env.OXIO_PROD_BRAND_ID?.trim());
}
// Thrown only while nothing has been sent to the carrier, so trying again is safe.
export class NotStarted extends Error {}
// Replaceable in tests, so no test can reach the carrier.
const carrier={
  findByEmail:getEndUserByEmail, get:getEndUser, provision:provisionEndUser, line:provisionOxioLine,
  brand:async()=>(await resolveOxioBrandId()).brandId, baseUrl:()=>getOxioConfig().baseUrl,
};
export type Carrier=typeof carrier;
type Identity={status:'new'}|{status:'known';endUserId:string}|{status:'conflict'};
/**
 * Read-only. A carrier customer is reused only for the owner of the same verified
 * email, under Dot's brand, and never when another Dot account already uses it.
 */
export async function findIdentity(userId:string,email:string,api:Carrier=carrier):Promise<Identity>{
  const found=await api.findByEmail(email);
  if(!found?.endUserId)return {status:'new'};
  const [customer,brandId]=await Promise.all([api.get(found.endUserId),api.brand()]);
  const {rowCount:taken}=await pool.query('SELECT 1 FROM users WHERE oxio_end_user_id=$1 AND id<>$2',[found.endUserId,userId]);
  if(taken || !brandId || customer.brandId!==brandId || customer.endUserId!==found.endUserId ||
    customer.email?.toLowerCase()!==email.toLowerCase())return {status:'conflict'};
  return {status:'known',endUserId:found.endUserId};
}
export async function issueLine(userId:string,api:Carrier=carrier):Promise<string>{
  const {rows:[user]}=await pool.query(`SELECT u.email,u.first_name AS "firstName",u.last_name AS "lastName" FROM users u JOIN auth_identities a ON a.user_id=u.id
    WHERE u.id=$1 AND u.enabled AND u.role='user' AND a.revoked_at IS NULL AND lower(a.verified_email)=lower(u.email)
    AND u.oxio_end_user_id IS NULL AND u.oxio_line_id IS NULL`,[userId]);
  if(!user)throw Error('Identity needs review');
  let identity;
  try{identity=await findIdentity(userId,user.email,api)}catch{throw new NotStarted('Carrier lookup unavailable')}
  let known=identity.status==='known';
  if(identity.status==='new'){
    const brandId=await api.brand();
    if(!brandId)throw Error('Brand required');
    const created=await api.provision(user);
    if(created.recovered){
      // The carrier knew this email although the lookup had missed it.
      identity=await findIdentity(userId,user.email,api);
      known=true;
    }else{
      const verified=await api.get(created.endUserId);
      if(verified.endUserId!==created.endUserId || verified.brandId!==brandId)throw Error('Identity mismatch');
      identity={status:'known' as const,endUserId:created.endUserId};
    }
  }
  if(identity.status!=='known')throw Error('Identity needs review');
  const {endUserId}=identity;
  const bound=await pool.query(`UPDATE users SET oxio_end_user_id=$2,oxio_sync_status='linked',oxio_last_sync_env=$3,oxio_last_sync_at=now()
    WHERE id=$1 AND oxio_end_user_id IS NULL AND email=$4 AND enabled
      AND NOT EXISTS (SELECT 1 FROM users other WHERE other.oxio_end_user_id=$2 AND other.id<>$1)`,[userId,endUserId,api.baseUrl(),user.email]);
  if(!bound.rowCount)throw Error('Binding changed');
  // A returning customer may already have a line. They paid for a new eSIM, so
  // allow one more. Each order is claimed once and the submission fence still
  // blocks a repeat, so this cannot create two lines for one payment.
  const line=await api.line({userId,expectedEndUserId:endUserId,countryCode:'CA',force:known,actor:{actorUserId:userId}});
  if(!line.ok || typeof line.body.lineId!=='string')throw Error('Line needs review');
  return line.body.lineId;
}
async function activate(userId:string):Promise<string>{
  if(!carrierReady())throw Error('Carrier unavailable');
  return issueLine(userId);
}
// Persist a claim BEFORE any carrier POST. Unknown outcomes require reconciliation,
// never a second blind submission (including after a restart).
export async function issuePaid(issuer=activate){
  await pool.query(`UPDATE dot_esim_orders SET state='review' WHERE state='activating' AND updated_at<now()-interval '15 minutes' AND live=$1`,[live]);
  const {rows}=await pool.query(`UPDATE dot_esim_orders SET state='activating',updated_at=now() WHERE id IN
   (SELECT id FROM dot_esim_orders WHERE state='paid' AND live=$1 AND paid_at IS NOT NULL ORDER BY paid_at LIMIT 3 FOR UPDATE SKIP LOCKED)
   RETURNING id,user_id`,[live]);
  for(const order of rows){
    let line:string|null=null;
    try{ line=await issuer(order.user_id) }catch(error){
      if(error instanceof NotStarted){
        console.warn('[checkout] Carrier unavailable; paid eSIM will be retried');
        await pool.query(`UPDATE dot_esim_orders SET state='paid',updated_at=now() WHERE id=$1 AND state='activating'`,[order.id]);
        continue;
      }
      console.warn('[checkout] Paid eSIM requires carrier review');
    }
    await pool.query(`UPDATE dot_esim_orders SET state=$2,line_id=$3,updated_at=now() WHERE id=$1 AND state='activating'`,[order.id,line?'issued':'review',line]);
  }
}
export async function reconcile(){
  await acceptPayments();
  if(carrierReady())await issuePaid();
}
