import {randomUUID} from 'node:crypto';
import {acceptGuestPayments} from './guest';
import { sessionPool as pool } from '@shared/db';
import { live } from './stripe';
import { paymentReversed, sandboxLine, sendAccessEmails } from './access';
import { rewardPass } from './rewards';
import { acceptPaygPayments, deliverPayg } from './payg';
import { clerkIssuer } from '../clerk-auth';
import { getStripeSync } from '../stripeClient';
import {createLine,getEndUser, getEndUserByEmail, getOxioConfig, provisionEndUser, resolveOxioBrandId} from '../oxio-client';
import {provisionOxioLine} from '../oxio-line-provisioning';

// Only synced Stripe data can move an order across the payment boundary. A
// CA$1 order opened before the switch to the US$1 product is still honoured.
const paidSession=(order:string,guest=false)=>`FROM ${guest?"dot_acp_orders o,":""} stripe.checkout_sessions s JOIN stripe.checkout_session_line_items l
      ON l.checkout_session=s.id AND l._account_id=s._account_id
    JOIN stripe.prices p ON p.id=l.price AND p._account_id=l._account_id
    WHERE o.session_id=s.id AND ${order} AND o.live=$1 AND s.livemode=o.live AND p.livemode=o.live AND s.mode='payment'
      AND s.status='complete' AND s.payment_status='paid' AND s.payment_intent IS NOT NULL
      AND s.amount_total=100 AND s.amount_subtotal=100 AND s.currency=p.currency AND l.currency=p.currency
      AND l.price=o.price_id AND l.quantity=1 AND l.amount_total=100
      AND (p.product,p.currency) IN (('esim_beta','usd'),('dot_no_expiry_esim','cad')) AND p.unit_amount=100 AND p.type='one_time'
      AND NOT EXISTS (SELECT 1 FROM stripe.checkout_session_line_items extra WHERE extra.checkout_session=s.id AND extra.id<>l.id)`;
export async function acceptPayments(){
  await pool.query(`UPDATE dot_esim_orders o SET state='paid',paid_at=now(),updated_at=now()
    ${paidSession(`o.state='open' AND s.client_reference_id=o.id::text AND s.metadata->>'order_id'=o.id::text AND s.metadata->>'sku'='esim_beta'`)}`,[live]);
}
export async function acceptAcpPayments(){
  await pool.query(`UPDATE dot_acp_orders o SET state='paid',paid_at=now(),updated_at=now(),
      email=lower(coalesce(o.email,s.customer_email,s.customer_details->>'email'))
    ${paidSession(`o.guest_attempt IS NULL AND o.state='open' AND s.metadata->>'acp_session_id'=o.id AND s.metadata->>'source'='acp_chatgpt'`)}`,[live]);
  await acceptGuestPayments(paidSession(`o.guest_attempt IS NOT NULL AND o.state='open' AND s.client_reference_id=o.id
    AND s.metadata->>'acp_session_id'=o.id AND s.metadata->>'source'='mcp_guest' AND s.metadata->>'product'='esim_beta'
    AND p.product='esim_beta' AND p.currency='usd'`,true));
}
export function carrierReady(){
  const c=getOxioConfig();
  return live && process.env.DOT_LIVE_CHECKOUT==='enabled' && c.configured && c.usingProductionSecrets &&
    c.environment==='production' && c.baseUrl==='https://api.brandvno.com' && Boolean(process.env.OXIO_PROD_BRAND_ID?.trim());
}
// Thrown only while nothing has been sent to the carrier, so trying again is safe.
export class NotStarted extends Error {}
/** Refunded or disputed before activation, so there is nothing to deliver. */
export class Reversed extends Error {}
// Replaceable in tests, so no test can reach the carrier.
const carrier={
  guestLine:createLine, findByEmail:getEndUserByEmail, get:getEndUser, provision:provisionEndUser, line:provisionOxioLine,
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
  const {rowCount:taken}=await pool.query('SELECT 1 FROM users WHERE oxio_end_user_id=$1 AND id<>$2 UNION ALL SELECT 1 FROM dot_acp_orders WHERE guest_carrier_id=$1',[found.endUserId,userId]);
  if(taken || !brandId || customer.brandId!==brandId || customer.endUserId!==found.endUserId ||
    customer.email?.toLowerCase()!==email.toLowerCase())return {status:'conflict'};
  return {status:'known',endUserId:found.endUserId};
}
type Buyer={id:string;email:string;firstName:string|null;lastName:string|null};
async function linkIdentity(user:Buyer,api:Carrier):Promise<{endUserId:string;known:boolean}>{
  let identity;
  try{identity=await findIdentity(user.id,user.email,api)}catch{throw new NotStarted('Carrier lookup unavailable')}
  let known=identity.status==='known';
  if(identity.status==='new'){
    let brandId;
    try{brandId=await api.brand()}catch{throw new NotStarted('Carrier lookup unavailable')}
    if(!brandId)throw new NotStarted('Brand required');
    const created=await api.provision({email:user.email,firstName:user.firstName,lastName:user.lastName});
    if(created.recovered){
      // The carrier knew this email although the lookup had missed it.
      identity=await findIdentity(user.id,user.email,api);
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
      AND NOT EXISTS (SELECT 1 FROM users other WHERE other.oxio_end_user_id=$2 AND other.id<>$1)`,[user.id,endUserId,api.baseUrl(),user.email]);
  if(!bound.rowCount)throw Error('Binding changed');
  return {endUserId,known};
}
export async function issueLine(userId:string,api:Carrier=carrier):Promise<string>{
  const {rows:[user]}=await pool.query(`SELECT u.email,u.first_name AS "firstName",u.last_name AS "lastName" FROM users u JOIN auth_identities a ON a.user_id=u.id
    WHERE u.id=$1 AND u.enabled AND u.role IN ('user','owner') AND a.revoked_at IS NULL AND lower(a.verified_email)=lower(u.email)
    AND u.oxio_end_user_id IS NULL AND u.oxio_line_id IS NULL`,[userId]);
  if(!user)throw Error('Identity needs review');
  const {endUserId,known}=await linkIdentity({id:userId,...user},api);
  // A returning customer may already have a line. They paid for a new eSIM, so
  // allow one more. Each order is claimed once and the submission fence still
  // blocks a repeat, so this cannot create two lines for one payment.
  const line=await api.line({userId,expectedEndUserId:endUserId,countryCode:'CA',force:known,actor:{actorUserId:userId}});
  if(!line.ok || typeof line.body.lineId!=='string')throw Error('Line needs review');
  return line.body.lineId;
}
/**
 * The local record for a ChatGPT buyer. A new one can be claimed later by signing
 * up with the same email: Clerk must verify that email first.
 */
type AcpBuyer=Buyer&{enabled:boolean;endUserId:string|null};
async function acpBuyer(order:{email:string;first_name:string|null;last_name:string|null}):Promise<AcpBuyer[]>{
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    // Same lock as sign-in, so a simultaneous sign-up cannot create a second account.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`clerk-link:${clerkIssuer()}:${order.email}`]);
    const find=()=>client.query(`SELECT id,email,first_name AS "firstName",last_name AS "lastName",enabled,oxio_end_user_id AS "endUserId"
      FROM users WHERE lower(email)=$1 FOR UPDATE`,[order.email]);
    let {rows}=await find();
    if(!rows.length){
      const added=await client.query(`INSERT INTO users(email,first_name,last_name,role) VALUES($1,$2,$3,'user') RETURNING id`,[order.email,order.first_name,order.last_name]);
      await client.query(`INSERT INTO auth_signin_cohort(issuer,user_id,email_lower,enrolled_by) VALUES($1,$2,$3,'chatgpt-checkout')`,[clerkIssuer(),added.rows[0].id,order.email]);
      ({rows}=await find());
    }
    await client.query('COMMIT');
    return rows;
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}
/**
 * Give a guest order to the Dot account with its delivery email, creating the account if
 * needed. Only someone who can open that inbox can sign in to it. Null when there is no usable account.
 */
export async function linkGuest(orderId:string):Promise<AcpBuyer|null>{
  const {rows:[guest]}=await pool.query(`SELECT g.email,o.first_name,o.last_name FROM dot_acp_orders o JOIN dot_guest_customers g ON g.id=o.guest_id WHERE o.id=$1`,[orderId]);
  if(!guest)return null;
  const buyers=await acpBuyer(guest);
  if(buyers.length!==1||!buyers[0].enabled)return null;
  await pool.query(`WITH linked AS (UPDATE dot_acp_orders SET user_id=$2 WHERE id=$1)
    UPDATE dot_rewards SET user_id=$2 WHERE order_key='acp:'||$1 AND user_id IS NULL AND state='waiting'`,[orderId,buyers[0].id]);
  return buyers[0];
}
// For a paid guest order whose email cannot use its own carrier record. The customer still
// gets the eSIM, under an opaque address that belongs to this order only.
async function issueGuestLine(orderId:string,api:Carrier){
  let brand;
  try{brand=await api.brand()}catch{throw new NotStarted()}
  if(!brand)throw new NotStarted();
  const email=`guest-${randomUUID()}@guest.dotmobile.app`;
  const created=await api.provision({email,firstName:'Dot',lastName:'Guest'});
  if(created.recovered||!created.endUserId)throw Error('Review identity');
  const {rowCount}=await pool.query(`UPDATE dot_acp_orders SET guest_carrier_id=$2 WHERE id=$1 AND state='activating'
    AND guest_carrier_id IS NULL AND guest_id IS NOT NULL AND revoked_at IS NULL`,[orderId,created.endUserId]);
  if(!rowCount)throw Error('Review identity');
  const verified=await api.get(created.endUserId);
  if(verified.brandId!==brand||verified.endUserId!==created.endUserId||verified.email?.toLowerCase()!==email)throw Error('Review identity');
  const line=await api.guestLine({endUserId:created.endUserId,countryCode:'CA'});
  if(!line.lineId||line.planId)throw Error('Review line');
  return line.lineId;
}
export async function issueAcpLine(orderId:string,api:Carrier=carrier,reversed=paymentReversed):Promise<string>{
  const {rows:[order]}=await pool.query('SELECT guest_attempt,guest_id,email,first_name,last_name,session_id FROM dot_acp_orders WHERE id=$1',[orderId]);
  if(!order||!(order.guest_attempt?order.guest_id:order.email))throw Error('Order needs review');
  let refunded;
  try{refunded=await reversed(order.session_id)}catch{throw new NotStarted('Payment check unavailable')}
  if(refunded)throw new Reversed('Payment was refunded or disputed');
  let buyers:AcpBuyer[];
  try{
    if(order.guest_attempt){
      const guest=await linkGuest(orderId);
      if(!guest||!guest.endUserId&&(await findIdentity(guest.id,guest.email,api)).status==='conflict')return issueGuestLine(orderId,api);
      buyers=[guest];
    }else buyers=await acpBuyer(order);
  }catch{throw new NotStarted('Account lookup unavailable')}
  const [buyer]=buyers;
  if(buyers.length!==1||!buyer.enabled)throw Error('Identity needs review');
  await pool.query('UPDATE dot_acp_orders SET user_id=$2 WHERE id=$1',[orderId,buyer.id]);
  const {endUserId,known}=buyer.endUserId?{endUserId:buyer.endUserId as string,known:true}:await linkIdentity(buyer,api);
  const line=await api.line({userId:buyer.id,expectedEndUserId:endUserId,countryCode:'CA',force:known,actor:{actorUserId:buyer.id}});
  if(!line.ok || typeof line.body.lineId!=='string')throw Error('Line needs review');
  return line.body.lineId;
}
async function activate(userId:string):Promise<string>{
  if(!carrierReady())throw Error('Carrier unavailable');
  return issueLine(userId);
}
// Persist a claim BEFORE any carrier POST. Unknown outcomes require reconciliation,
// never a second blind submission (including after a restart).
export const issuePaid=(issuer=activate)=>issueOrders('dot_esim_orders',order=>issuer(order.user_id));
export const issueAcpPaid=(issuer=issueAcpLine)=>issueOrders('dot_acp_orders',order=>issuer(order.id));
async function issueOrders(table:'dot_esim_orders'|'dot_acp_orders',issuer:(order:{id:string;user_id:string})=>Promise<string>){
  await pool.query(`UPDATE ${table} SET state='review' WHERE state='activating' AND updated_at<now()-interval '15 minutes' AND live=$1`,[live]);
  const {rows}=await pool.query(`UPDATE ${table} SET state='activating',updated_at=now() WHERE id IN
   (SELECT id FROM ${table} WHERE state='paid' AND live=$1 AND paid_at IS NOT NULL ${table==='dot_acp_orders'?'AND revoked_at IS NULL AND (retry_after IS NULL OR retry_after<=now())':''} ORDER BY paid_at LIMIT 3 FOR UPDATE SKIP LOCKED)
   RETURNING id,user_id${table==='dot_acp_orders'?',guest_attempt':''}`,[live]);
  for(const order of rows){
    let line:string|null=null;
    try{ line=await issuer(order) }catch(error){
      if(error instanceof NotStarted&&order.guest_attempt){
        await pool.query(`UPDATE dot_acp_orders SET guest_retries=guest_retries+1,updated_at=now(),
          state=CASE WHEN guest_retries>=5 THEN 'review' ELSE 'paid' END,
          retry_after=now()+power(2,guest_retries)*interval '1 minute' WHERE id=$1 AND state='activating'`,[order.id]);
        continue;
      }
      if(error instanceof NotStarted){
        console.warn('[checkout] Carrier unavailable; paid eSIM will be retried');
        await pool.query(`UPDATE ${table} SET state='paid',updated_at=now() WHERE id=$1 AND state='activating'`,[order.id]);
        continue;
      }
      if(error instanceof Reversed){
        await pool.query(`UPDATE dot_acp_orders SET state='canceled',revoked_at=now(),updated_at=now() WHERE id=$1 AND state='activating'`,[order.id]);
        continue;
      }
      console.warn('[checkout] Paid eSIM requires carrier review');
    }
    await pool.query(`UPDATE ${table} SET state=$2,line_id=$3,updated_at=now() WHERE id=$1 AND state='activating'`,[order.id,line?'issued':'review',line]);
  }
}
/** Ask Stripe about open orders, in case a payment notification is late or lost. */
export async function pollOpenOrders(sync=async(session:string)=>{await (await getStripeSync()).syncSingleEntity(session)}){
  for(const table of ['dot_esim_orders','dot_acp_orders','dot_payg_orders']){
    const {rows}=await pool.query(`UPDATE ${table} SET updated_at=now() WHERE id IN (SELECT o.id FROM ${table} o
      WHERE o.state='open' AND o.live=$1 AND o.session_id IS NOT NULL AND o.updated_at<now()-interval '1 minute'
        AND NOT EXISTS (SELECT 1 FROM stripe.checkout_sessions s WHERE s.id=o.session_id AND s.status='expired')
      ORDER BY o.updated_at LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING session_id`,[live]);
    for(const {session_id} of rows)try{await sync(session_id)}catch{console.warn('[checkout] Could not check an open order; will retry')}
  }
}
export async function reconcile(){
  await acceptPayments();
  await acceptAcpPayments();
  await acceptPaygPayments();
  if(!live){await issueAcpPaid(async order=>{await linkGuest(order);return sandboxLine(order)});await sendAccessEmails();await rewardPass();return}
  if(!carrierReady())return;
  await issuePaid();
  await issueAcpPaid();
  await deliverPayg();
  await sendAccessEmails();
  await rewardPass();
}
