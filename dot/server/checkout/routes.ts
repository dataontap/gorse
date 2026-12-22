import type {Express} from 'express';
import {rateLimit} from 'express-rate-limit';
import {sessionPool as pool} from '@shared/db';
import {currentPrice,earns,ensureStripe,live,noPlan,origin} from './stripe';
import {carrierReady,findIdentity,pollOpenOrders,reconcile} from './fulfill';
import {getStripeSync,getUncachableStripeClient} from '../stripeClient';

export async function startSession(userId:string,email:string){
  const price=await currentPrice();
  const {rows:[order]}=await pool.query(`INSERT INTO dot_esim_orders(user_id,price_id,live) VALUES($1,$2,$3)
    ON CONFLICT(user_id) DO UPDATE SET user_id=excluded.user_id RETURNING *`,[userId,price,live]);
  if(order.live!==live)throw Error('Mode changed');
  if(order.state!=='open')return {state:order.state};
  if(order.session_id){
    await (await getStripeSync()).syncSingleEntity(order.session_id);
    const {rows:[existing]}=await pool.query('SELECT status,url FROM stripe.checkout_sessions WHERE id=$1 AND livemode=$2',[order.session_id,live]);
    if(existing?.status==='open' && existing.url){
      if(order.price_id===price)return {url:existing.url};
      // The price changed since this page was opened. Close it before replacing it.
      try{await (await getUncachableStripeClient()).checkout.sessions.expire(order.session_id)}catch{return {state:'confirming'}}
    }else if(existing?.status!=='expired')return {state:'confirming'};
    const next=await pool.query(`UPDATE dot_esim_orders SET attempt=attempt+1,session_id=NULL,price_id=$2,updated_at=now()
      WHERE id=$1 AND session_id=$3 AND state='open' RETURNING attempt`,[order.id,price,order.session_id]);
    if(!next.rowCount)return {state:'confirming'};
    order.attempt=next.rows[0].attempt;
    order.price_id=price;
  }
  if(order.price_id!==price){
    const moved=await pool.query(`UPDATE dot_esim_orders SET attempt=attempt+1,price_id=$2,updated_at=now()
      WHERE id=$1 AND attempt=$3 AND session_id IS NULL AND state='open' RETURNING attempt`,[order.id,price,order.attempt]);
    if(!moved.rowCount)return {state:'confirming'};
    order.attempt=moved.rows[0].attempt;
  }
  const stripe=await getUncachableStripeClient();
  const session=await stripe.checkout.sessions.create({
    branding_settings:{icon:{type:'url',url:origin()+'/favicon.png'},display_name:'Dot',background_color:'#222222',button_color:'#509aff'},
    mode:'payment',payment_method_types:['card'],customer_email:email,customer_creation:'always',
    line_items:[{price,quantity:1}],adaptive_pricing:{enabled:false},
    client_reference_id:order.id,metadata:{sku:'esim_beta',order_id:order.id},
    custom_text:{submit:{message:`${noPlan} ${earns(100)}`}},
    success_url:origin()+'/checkout?result=success',cancel_url:origin()+'/checkout?result=cancel',
  },{idempotencyKey:`dot-checkout-${order.id}-${order.attempt}`});
  if(!session.url||session.livemode!==live||session.currency!=='usd'||session.amount_total!==100)throw Error('Checkout mismatch');
  const saved=await pool.query(`UPDATE dot_esim_orders SET session_id=$2,updated_at=now() WHERE id=$1 AND attempt=$3 AND state='open' AND (session_id IS NULL OR session_id=$2)`,[order.id,session.id,order.attempt]);
  if(!saved.rowCount)return {state:'confirming'};
  return {url:session.url};
}

export function checkoutRoutes(app:Express){
  const run=async()=>{try{await ensureStripe();await pollOpenOrders();await reconcile()}catch{console.error('[checkout] Payment sync unavailable; will retry')}};
  if(!live||process.env.DOT_LIVE_CHECKOUT==='enabled'){
    void run();setInterval(run,30000).unref();
  }
  app.post('/api/dot/checkout/:action',rateLimit({windowMs:60000,limit:35}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const user=req.user as {id:string;role:string}|undefined;
    const subject=(req as any).clerkAuth?.userId;
    if(!user || !subject)return res.sendStatus(401);
    // The Owner can buy an eSIM too. Buying never changes their role.
    if(!['user','owner'].includes(user.role))return res.sendStatus(403);
    const action=req.params.action;
    if(!['start','status','confirm'].includes(action))return res.sendStatus(404);
    try{
      const {rows:[member]}=await pool.query(`SELECT u.email,u.oxio_end_user_id,u.oxio_line_id,o.state,o.session_id FROM users u JOIN auth_identities a ON a.user_id=u.id
        LEFT JOIN dot_esim_orders o ON o.user_id=u.id AND o.live=$3
        WHERE u.id=$1 AND a.subject=$2 AND a.provider='clerk' AND a.revoked_at IS NULL AND u.enabled AND u.role IN ('user','owner') AND lower(u.email)=lower(a.verified_email)`,[user.id,subject,live]);
      if(!member)return res.sendStatus(403);
      if(member.state && member.state!=='open')return res.json({state:!live && member.state==='paid'?'testPaid':member.state,waiting:!carrierReady()});
      if(action==='status')return res.json({state:member.state||'none'});
      if(live&&!carrierReady())return res.sendStatus(503);
      await ensureStripe();
      if(action==='confirm'){
        if(member.session_id){await (await getStripeSync()).syncSingleEntity(member.session_id);await reconcile()}
        return res.json({state:'confirming'});
      }
      if(member.oxio_end_user_id||member.oxio_line_id)return res.json({state:'existing'});
      // Settle this before payment, so an unusable email is never charged.
      if(live&&(await findIdentity(user.id,member.email)).status==='conflict')return res.json({state:'emailConflict'});
      return res.json(await startSession(user.id,member.email));
    }catch{console.warn('[checkout] Could not process request');return res.sendStatus(503)}
  });
}
