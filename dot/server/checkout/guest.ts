import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {sessionPool as pool} from '@shared/db';
import {currentPrice,live} from './stripe';
import {id,paymentPage} from './acp';
import {carrierReady} from './fulfill';

export const address=z.string().trim().max(254).email().refine(v=>v.split('@')[0].length<=64).transform(v=>v.toLowerCase());
export const attemptId=z.string().regex(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
// Both checkout paths reserve the same unique key, even if sign-in changes mid-retry.
export const attemptHash=(attempt:string)=>createHash('sha256').update(attemptId.parse(attempt).toLowerCase()).digest('hex');
export const checkoutKey=(hash:string)=>`mcp:${live?'live':'test'}:${hash}`;
export async function guestCheckout(email?:string,attempt:string=randomUUID(),page=paymentPage){
  if(live&&(!carrierReady()||process.env.DOT_GUEST_CHECKOUT!=='enabled'))throw Error('Paused');
  const confirmed=email===undefined?null:address.parse(email);
  const hash=attemptHash(attempt);
  const price=await currentPrice();
  const db=await pool.connect();
  let order;
  try{
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`guest:${confirmed??hash}`]);
    ({rows:[order]}=await db.query('SELECT * FROM dot_acp_orders WHERE live=$1 AND guest_attempt=$2',[live,hash]));
    if(!order){
      ({rows:[order]}=await db.query(`INSERT INTO dot_acp_orders(id,item_id,order_id,price_id,live,confirmed_email,guest_attempt,idempotency_key)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8 WHERE $6::text IS NULL OR (SELECT count(*) FROM dot_acp_orders
          WHERE live=$5 AND confirmed_email=$6 AND guest_attempt IS NOT NULL AND created_at>now()-interval '1 hour')<5
        ON CONFLICT DO NOTHING RETURNING *`,[id('acp_cs_',24),id('li_',16),id('acp_ord_',20),price,live,confirmed,hash,checkoutKey(hash)]));
    }
    await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
  // Never return status or a replacement payment page on a closed attempt.
  if(!order||order.confirmed_email!==confirmed||order.state!=='open'||(!order.session_id&&Date.now()-order.created_at.getTime()>23*3600000))return null;
  const url=await page(order);
  return url?{order_id:order.id,checkout_url:url,amount:100,currency:'usd',status:'pending_payment' as const}:null;
}

// Called only for StripeSync rows that passed the single-item payment predicate.
export async function acceptGuestPayments(predicate:string){
  await pool.query(`UPDATE dot_acp_orders o SET state='canceled',updated_at=now() FROM stripe.checkout_sessions s
    WHERE o.live=$1 AND o.guest_attempt IS NOT NULL AND o.state='open' AND s.id=o.session_id AND s.livemode=o.live AND s.status='expired' AND s.payment_status='unpaid'`,[live]);
  const {rows}=await pool.query(`SELECT o.id,o.session_id,o.confirmed_email,s.payment_intent,s.customer_details->>'email' AS final ${predicate}`,[live]);
  for(const order of rows){
    // Billing details never override a confirmed recipient, even if malformed.
    const recipient=address.safeParse(order.confirmed_email??order.final);
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const locked=await db.query(`SELECT 1 FROM dot_acp_orders WHERE id=$1 AND state='open' AND session_id=$2 FOR UPDATE`,[order.id,order.session_id]);
      if(locked.rowCount){
        let guest=null;
        if(recipient.success){
          const {rows:[customer]}=await db.query(`INSERT INTO dot_guest_customers(live,email) VALUES($1,$2)
            ON CONFLICT(live,email) DO UPDATE SET email=excluded.email RETURNING id`,[live,recipient.data]);
          guest=customer.id;
        }
        // The upsert serializes payments even when Stripe collected the address.
        const excessive=guest&&(await db.query(`SELECT 1 FROM dot_acp_orders WHERE guest_id=$1 AND paid_at>now()-interval '1 hour' LIMIT 1 OFFSET 4`,[guest])).rowCount;
        await db.query(`UPDATE dot_acp_orders SET state=$2,paid_at=now(),updated_at=now(),guest_id=$3,guest_intent=$4 WHERE id=$1`,[order.id,recipient.success&&!excessive?'paid':'review',guest,order.payment_intent]);
        await db.query(`INSERT INTO dot_rewards(order_key,live,amount_cents,session_id) VALUES($1,$2,100,$3) ON CONFLICT DO NOTHING`,['acp:'+order.id,live,order.session_id]);
      }
      await db.query('COMMIT');
    }catch(e){
      await db.query('ROLLBACK');
      if((e as any).constraint!=='dot_guest_payment')throw e;
      await db.query(`UPDATE dot_acp_orders SET state='review',updated_at=now() WHERE id=$1 AND state='open'`,[order.id]);
    }finally{db.release()}
  }
}
