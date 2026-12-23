// GLOBAL PAYG data through Stripe: pay, then add the carrier plan to the member's
// own active line, with a normal subscription, order and payment record.
import {GLOBAL_PAYG_ID, GLOBAL_PAYG_SECONDS} from '@shared/global-templates';
import type {Express} from 'express';
import {rateLimit} from 'express-rate-limit';
import {sessionPool as pool} from '@shared/db';
import {getStripeSync,getUncachableStripeClient} from '../stripeClient';
import {attachTopUpPlanToLine} from '../oxio-plan-attach';
import {refreshOxioLinesForUser} from '../oxio-line-refresh';
import {earns,ensureStripe,live,origin} from './stripe';
import {carrierReady,reconcile} from './fulfill';
import {activeOffer} from './offers';
import {PAYG_CENTS} from '@shared/payg-offer';

export const PAYG_PLAN=GLOBAL_PAYG_ID;
const product='global_data_10gb', livePrice='price_1SegOhJnTfh0bNQQqXC0Ogd1';
const page='/checkout?plan=global-payg';

export async function paygPrice():Promise<string>{
  const {rows}=await pool.query(`SELECT p.id,s.name,s.description FROM stripe.prices p JOIN stripe.products s ON s.id=p.product AND s._account_id=p._account_id
    WHERE s.id=$2 AND ($3::text IS NULL OR p.id=$3) AND p.active AND s.active AND p.livemode=$1 AND s.livemode=$1
      AND p.currency='usd' AND p.unit_amount=2000 AND p.type='one_time'`,[live,product,live?livePrice:null]);
  if(rows.length!==1)throw Error('No single active GLOBAL PAYG price');
  // The carrier plan holds 10 GB. Never charge while the payment page promises another amount.
  const amounts=`${rows[0].name} ${rows[0].description||''}`.match(/\d+(?:\.\d+)?\s*GB/gi)||[];
  if(!amounts.length||amounts.some(amount=>parseFloat(amount)!==10))throw Error('Stripe product does not describe 10 GB');
  return rows[0].id;
}
const current=async(userId:string)=>(await pool.query(`SELECT o.*,s.expires_at FROM dot_payg_orders o
  LEFT JOIN user_subscriptions s ON s.id=o.subscription_id AND s.user_id=o.user_id
  WHERE o.user_id=$1 AND o.live=$2 ORDER BY o.created_at DESC LIMIT 1`,[userId,live])).rows[0];
const activeLines=async(userId:string)=>(await pool.query(`SELECT line_id AS id,phone_number AS phone,right(iccid,4) AS iccid FROM oxio_lines
  WHERE user_id=$1 AND archived_at IS NULL AND oxio_environment='production' AND upper(status) IN ('ACTIVE','ACTIVATED') ORDER BY created_at`,[userId])).rows;

/** One reusable coupon per discount, limited to the 10 GB product. Customers see the discount on the Stripe page. */
async function coupon(stripe:Awaited<ReturnType<typeof getUncachableStripeClient>>,percent:number){
  const id=`dot-payg-${percent}-off`;
  try{await stripe.coupons.create({id,name:`${percent}% off from Dot support`,percent_off:percent,duration:'once',applies_to:{products:[product]}})}
  catch(error){if((error as {code?:string}).code!=='resource_already_exists')throw error}
  return id;
}

export async function startPayg(userId:string,email:string,lineId:string|null,shownCents?:number){
  const price=await paygPrice(), offer=await activeOffer(userId), cents=offer?.cents??PAYG_CENTS;
  // Never open a payment for a different amount than the page showed.
  if(shownCents!==undefined&&shownCents!==cents)return {state:'priceChanged',offer};
  await pool.query(`INSERT INTO dot_payg_orders(user_id,price_id,live,line_id,amount_cents,offer_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[userId,price,live,lineId,cents,offer?.id??null]);
  let {rows:[order]}=await pool.query(`SELECT * FROM dot_payg_orders WHERE user_id=$1 AND live=$2 AND state<>'issued'`,[userId,live]);
  if(!order)return {state:'confirming'};
  if(order.state!=='open')return {state:order.state};
  const same=()=>order.line_id===lineId&&order.price_id===price&&order.amount_cents===cents&&order.offer_id===(offer?.id??null);
  const stripe=await getUncachableStripeClient();
  if(order.session_id){
    const old=await stripe.checkout.sessions.retrieve(order.session_id);
    if(old.status==='open'&&old.url&&old.metadata?.validity_seconds===String(GLOBAL_PAYG_SECONDS)&&same())return {url:old.url};
    if(old.status==='open')try{await stripe.checkout.sessions.expire(old.id)}catch{return {state:'confirming'}}
    else if(old.status!=='expired')return {state:'confirming'};
  }
  if(order.session_id||!same()){
    ({rows:[order]}=await pool.query(`UPDATE dot_payg_orders SET attempt=attempt+1,session_id=NULL,line_id=$2,price_id=$3,amount_cents=$5,offer_id=$6,updated_at=now()
      WHERE id=$1 AND attempt=$4 AND state='open' RETURNING *`,[order.id,lineId,price,order.attempt,cents,offer?.id??null]));
    if(!order)return {state:'confirming'};
  }
  const session=await stripe.checkout.sessions.create({
    branding_settings:{icon:{type:'url',url:origin()+'/favicon.png'},display_name:'Dot',background_color:'#222222',button_color:'#509aff'},
    mode:'payment',payment_method_types:['card'],customer_email:email,customer_creation:'always',
    line_items:[{price,quantity:1}],adaptive_pricing:{enabled:false},custom_text:{submit:{message:earns(cents)}},
    ...(offer?.percent?{discounts:[{coupon:await coupon(stripe,offer.percent)}]}:{}),
    client_reference_id:order.id,metadata:{sku:'global_payg',order_id:order.id,validity_seconds:String(GLOBAL_PAYG_SECONDS)},
    success_url:`${origin()}${page}&result=success`,cancel_url:`${origin()}${page}&result=cancel`,
  },{idempotencyKey:`dot-payg-${order.id}-${order.attempt}`});
  if(!session.url||session.livemode!==live||session.currency!=='usd'||session.amount_total!==cents)throw Error('Checkout mismatch');
  const saved=await pool.query(`UPDATE dot_payg_orders SET session_id=$2,updated_at=now() WHERE id=$1 AND attempt=$3 AND state='open' AND (session_id IS NULL OR session_id=$2)`,[order.id,session.id,order.attempt]);
  return saved.rowCount?{url:session.url}:{state:'confirming'};
}

/** Record each confirmed payment once, with its subscription, order and payment history. */
export async function acceptPaygPayments(){
  const {rows}=await pool.query(`SELECT o.id,o.session_id,s.payment_intent,s.metadata->>'validity_seconds' AS validity FROM dot_payg_orders o JOIN stripe.checkout_sessions s ON s.id=o.session_id
    JOIN stripe.checkout_session_line_items l ON l.checkout_session=s.id AND l._account_id=s._account_id
    JOIN stripe.prices p ON p.id=l.price AND p._account_id=l._account_id
    WHERE o.state='open' AND o.live=$1 AND s.livemode=o.live AND p.livemode=o.live AND s.mode='payment'
      AND s.client_reference_id=o.id::text AND s.metadata->>'order_id'=o.id::text AND s.metadata->>'sku'='global_payg'
      AND s.status='complete' AND s.payment_status='paid' AND s.payment_intent IS NOT NULL
      AND s.amount_total=o.amount_cents AND s.amount_subtotal=2000 AND s.currency='usd' AND l.currency='usd'
      AND l.price=o.price_id AND l.quantity=1 AND l.amount_total=o.amount_cents
      AND p.product=$2 AND p.currency='usd' AND p.unit_amount=2000 AND p.type='one_time'
      AND NOT EXISTS (SELECT 1 FROM stripe.checkout_session_line_items extra WHERE extra.checkout_session=s.id AND extra.id<>l.id)`,[live,product]);
  // Sandbox purchases are labelled as test payments in the member's history.
  const mode=live?'live':'test', settlement=live?'settled':'simulated';
  for(const {id,session_id,payment_intent,validity} of rows){
    // Old sessions have no validity marker. Never silently change their terms.
    if(validity != null && validity !== String(GLOBAL_PAYG_SECONDS)) {
      await pool.query(`UPDATE dot_payg_orders SET state='review',problem='Unrecognized validity on paid checkout',paid_at=now(),updated_at=now()
        WHERE id=$1 AND session_id=$2 AND state='open'`,[id,session_id]);
      continue;
    }
    const validitySeconds=validity == null ? 30*86400 : GLOBAL_PAYG_SECONDS;
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const {rows:[order]}=await client.query(`UPDATE dot_payg_orders SET state='paid',paid_at=now(),updated_at=now() WHERE id=$1 AND session_id=$2 AND state='open' RETURNING *`,[id,session_id]);
      if(order){
        const paid=(order.amount_cents/100).toFixed(2);
        const meta=JSON.stringify({validitySeconds,checkout:'stripe',checkoutOrderId:id,checkoutSessionId:order.session_id,lineId:order.line_id,paymentAmount:paid,paymentCurrency:'USD',
          ...(order.offer_id?{offerId:order.offer_id,fullPrice:'20.00'}:{})});
        const {rows:[sub]}=await client.query(`INSERT INTO user_subscriptions(user_id,plan_id,status,activated_at,billing_cycle_start,auto_renew,metadata)
          VALUES($1,$2,'created',NULL,NULL,false,$3) RETURNING id`,[order.user_id,PAYG_PLAN,meta]);
        await client.query(`INSERT INTO orders(order_number,user_id,subscription_id,plan_id,order_type,status,source,actor_id,actor_role,payment_mode,settlement_status,new_state,metadata)
          VALUES($1,$2,$3,$4,'plan_purchase','pending','stripe_checkout',$2,'user',$5,$6,'created',$7)`,
          [`PAYG-${id}`,order.user_id,sub.id,PAYG_PLAN,mode,settlement,meta]);
        await client.query(`INSERT INTO payments(user_id,subscription_id,amount,currency,status,payment_mode,settlement_status,payment_method,transaction_id,source,actor_id,actor_role,description,metadata)
          VALUES($1,$2,$7,'USD','completed',$3,$4,'Stripe',$5,'stripe_checkout',$1,'user','GLOBAL PAYG 10 GB',$6)`,
          [order.user_id,sub.id,mode,settlement,payment_intent,meta,paid]);
        await client.query('UPDATE dot_payg_orders SET subscription_id=$2 WHERE id=$1',[id,sub.id]);
      }
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
  }
}

async function complete(order:Record<string,any>){
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const {rows:[earlier]}=await client.query(`SELECT id FROM user_subscriptions WHERE user_id=$1 AND plan_id=$2 AND status='active' AND id<>$3
      AND coalesce(metadata->>'topUp','')<>'true' ORDER BY id LIMIT 1`,[order.user_id,PAYG_PLAN,order.subscription_id]);
    const extra=JSON.stringify(earlier?{topUp:true,topUpOf:earlier.id}:{});
    // The app validity belongs to this payment. Billing cadence is independent.
    const activated=await client.query(`UPDATE user_subscriptions SET status='active',activated_at=now(),billing_cycle_start=now(),
      expires_at=now()+CASE WHEN metadata->>'validitySeconds'=$3::text THEN $3::integer * interval '1 second' ELSE interval '30 days' END,
      billing_cycle_end=now()+interval '30 days',metadata=metadata||$2::jsonb,updated_at=now() WHERE id=$1 AND status='created' AND activated_at IS NULL
      AND plan_id=$4 AND user_id=$5 AND metadata->>'checkoutOrderId'=$6`,
      [order.subscription_id,extra,GLOBAL_PAYG_SECONDS,PAYG_PLAN,order.user_id,order.id]);
    if(activated.rowCount!==1)throw Error('PAYG activation does not match the purchased subscription');
    await client.query(`INSERT INTO subscription_events(subscription_id,user_id,event_type,from_state,to_state,actor_id,actor_role,metadata)
      VALUES($1,$2,$3,'created','active',$2,'user',$4)`,[order.subscription_id,order.user_id,earlier?'topup_activated':'activated',JSON.stringify({checkoutOrderId:order.id})]);
    await client.query(`UPDATE orders SET status='completed',new_state='active',previous_state='created',completed_at=now(),updated_at=now() WHERE order_number=$1`,[`PAYG-${order.id}`]);
    if(!earlier)await client.query(`UPDATE oxio_lines SET subscription_id=$2 WHERE line_id=$1 AND subscription_id IS NULL`,[order.line_id,order.subscription_id]);
    await client.query(`UPDATE dot_payg_orders SET state='issued',problem=NULL,updated_at=now() WHERE id=$1 AND state='activating'`,[order.id]);
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}

/** Add the paid plan. Only a proven "nothing was sent" is tried again. */
export async function deliverPayg(attach:typeof attachTopUpPlanToLine=attachTopUpPlanToLine){
  await pool.query(`UPDATE dot_payg_orders SET state='review',problem='interrupted' WHERE state='activating' AND updated_at<now()-interval '15 minutes' AND live=$1`,[live]);
  const {rows}=await pool.query(`UPDATE dot_payg_orders SET state='activating',updated_at=now() WHERE id IN
    (SELECT id FROM dot_payg_orders WHERE state='paid' AND live=$1 ORDER BY paid_at LIMIT 3 FOR UPDATE SKIP LOCKED) RETURNING *`,[live]);
  for(const order of rows){
    let state='review', problem='unknown';
    try{
      const line=async()=>(await pool.query(`SELECT id,line_id AS "lineId" FROM oxio_lines WHERE line_id=$1 AND user_id=$2 AND archived_at IS NULL`,[order.line_id,order.user_id])).rows[0];
      const target=await line();
      if(!target)throw Error('Line is no longer on this account');
      const result=await attach(target,PAYG_PLAN,{
        ownerUserId:order.user_id,
        beforeSubmit:async()=>{
          const {rowCount}=await pool.query(`SELECT 1 FROM dot_payg_orders WHERE id=$1 AND state='activating'`,[order.id]);
          if(!rowCount||!await line())throw Error('Order changed before submission');
        },
        onBeforeAttach:async count=>{await pool.query('UPDATE dot_payg_orders SET carrier_baseline=$2,updated_at=now() WHERE id=$1',[order.id,count])},
        onAttachResponse:async([plan])=>{await pool.query('UPDATE dot_payg_orders SET carrier_plan_id=$2 WHERE id=$1',[order.id,plan])},
      });
      if(result.outcome==='attached'){await complete(order);continue}
      problem=`${result.outcome}: ${result.detail}`.slice(0,300);
      if(result.outcome==='skipped'||result.submissionDisposition==='not_submitted_retryable')state='paid';
    }catch(error){problem=error instanceof Error?error.message.slice(0,300):'unknown'}
    console.warn(`[checkout] GLOBAL PAYG order ${order.id} ${state==='paid'?'will be retried':'needs review'}: ${problem}`);
    await pool.query(`UPDATE dot_payg_orders SET state=$2,problem=$3,updated_at=now() WHERE id=$1 AND state='activating'`,[order.id,state,problem]);
  }
}

export function paygRoutes(app:Express){
  app.post('/api/dot/payg/:action',rateLimit({windowMs:60000,limit:35}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const user=req.user as {id:string}|undefined, subject=(req as any).clerkAuth?.userId;
    if(!user||!subject)return res.sendStatus(401);
    const action=req.params.action;
    if(!['start','status','confirm'].includes(action))return res.sendStatus(404);
    try{
      const {rows:[member]}=await pool.query(`SELECT u.email FROM users u JOIN auth_identities a ON a.user_id=u.id
        WHERE u.id=$1 AND a.subject=$2 AND a.provider='clerk' AND a.revoked_at IS NULL AND u.enabled AND lower(u.email)=lower(a.verified_email)`,[user.id,subject]);
      if(!member)return res.sendStatus(403);
      const answer=(order:any)=>({state:!order?'none':!live&&order.state==='paid'?'testPaid':order.state,
        expiresAt:order?.state==='issued'?order.expires_at:null,cents:order?.amount_cents??PAYG_CENTS});
      const order=await current(user.id);
      if(action==='status')return res.json({...answer(order),offer:await activeOffer(user.id)});
      if(action==='confirm'){
        if(order?.state==='open'&&order.session_id){
          await ensureStripe();
          await (await getStripeSync()).syncSingleEntity(order.session_id);
          await reconcile();
        }
        return res.json(answer(await current(user.id)));
      }
      // An unfinished paid order must finish first. A sandbox one never reaches the carrier.
      if(order&&!['open','issued'].includes(order.state))return res.json(answer(order));
      let lineId:string|null=null;
      if(live){
        if(!carrierReady())return res.sendStatus(503);
        await refreshOxioLinesForUser(user.id).catch(()=>undefined);
        const lines=await activeLines(user.id);
        if(!lines.length)return res.json({state:'noLine'});
        const chosen=lines.length===1?lines[0]:lines.find(line=>line.id===req.body?.lineId);
        if(!chosen)return res.json({state:'chooseLine',lines:lines.map(line=>({id:line.id,label:line.phone||`eSIM ending ${line.iccid||'unknown'}`}))});
        lineId=chosen.id;
      }
      await ensureStripe();
      return res.json(await startPayg(user.id,member.email,lineId,Number.isInteger(req.body?.cents)?req.body.cents:undefined));
    }catch(error){console.warn('[checkout] GLOBAL PAYG request failed:',error instanceof Error?error.message:'unknown');return res.sendStatus(503)}
  });
}
