import express, {type Express} from 'express';
import {runMigrations} from 'stripe-replit-sync';
import {rewardAmount} from '@shared/rewards';
import {getDatabaseUrl} from '@shared/database-url';
import {sessionPool} from '@shared/db';
import {getStripeSync,getUncachableStripeClient} from '../stripeClient';

export const live=process.env.NODE_ENV==='production';
// The US$1 eSIM product that the website and ChatGPT checkout have always sold.
// The live product has more than one active price, so pin the original one.
export const productId='esim_beta';
const livePrice='price_1S7Yc6JnTfh0bNQQVeLeprXe';
export const noPlan='This is an eSIM profile only. No data plan is included.';
export const earns=(cents:number)=>`You also earn ${rewardAmount(cents)} DOTM tokens with this purchase.`;
export function origin(){
  const host=live?'gorse.dotmobile.app':process.env.REPLIT_DEV_DOMAIN;
  if(!host || !/^[a-z0-9.-]+$/i.test(host))throw Error('Missing checkout origin');
  return `https://${host}`;
}
let syncReady=false;
let initializing:Promise<void>|undefined;
export function ensureStripe(){
  if(syncReady)return Promise.resolve();
  if(!initializing)initializing=initialize().finally(()=>{initializing=undefined});
  return initializing;
}
async function initialize(){
  // Never backfill an existing merchant's customers into the new member store.
  if(live && process.env.DOT_LIVE_CHECKOUT !== 'enabled')throw Error('Live checkout disabled');
  const stripe=await getUncachableStripeClient();
  const product=await stripe.products.retrieve(productId);
  if(!product.active || product.livemode!==live)throw Error('Product mode mismatch');
  // The live application role cannot change the schema. An operator applies these
  // migrations there (see README), so running them here would always fail.
  if(!live)await runMigrations({databaseUrl:getDatabaseUrl()});
  const sync=await getStripeSync();
  const url=origin()+'/api/stripe/webhook';
  // The SDK replaces orphaned managed endpoints. Never replace another app's.
  const endpoints=await stripe.webhookEndpoints.list({limit:100});
  if(endpoints.has_more || endpoints.data.some(e=>e.url!==url && /stripe[-_ ]?sync/i.test(`${e.metadata.managed_by} ${e.description}`)))throw Error('Unrelated managed webhook');
  const events=["checkout.session.completed","checkout.session.expired","checkout.session.async_payment_succeeded","product.updated","price.updated"] as const;
  const webhook=await sync.findOrCreateManagedWebhook(url,{enabled_events:[...events]});
  if(!live && (webhook.enabled_events.length!==events.length || events.some(event=>!webhook.enabled_events.includes(event)))){
    await stripe.webhookEndpoints.update(webhook.id,{enabled_events:[...events]});
  }
  if(live){
    await sync.syncBackfill({object:'product'});
    await sync.syncBackfill({object:'price'});
  }else await sync.syncBackfill({object:'all'});
  await currentPrice();
  syncReady=true;
}
export async function currentPrice():Promise<string>{
  const {rows}=await sessionPool.query(`SELECT p.id FROM stripe.prices p JOIN stripe.products s ON s.id=p.product AND s._account_id=p._account_id
    WHERE s.id=$2 AND ($3::text IS NULL OR p.id=$3) AND p.active AND s.active AND p.livemode=$1 AND s.livemode=$1
    AND p.currency='usd' AND p.unit_amount=100 AND p.type='one_time'`,[live,productId,live?livePrice:null]);
  if(rows.length!==1)throw Error('No single active USD price');
  return rows[0].id;
}
export function stripeWebhook(app:Express,onPayment:()=>Promise<unknown>){
  app.post('/api/stripe/webhook',express.raw({type:'application/json'}),async(req,res)=>{
    const signature=req.get('stripe-signature');
    if(!signature||!Buffer.isBuffer(req.body))return res.sendStatus(400);
    if(!syncReady)return res.sendStatus(503);
    try{await (await getStripeSync()).processWebhook(req.body,signature)}
    catch{return res.sendStatus(400)}
    // Activate now, inside the request: an idle autoscale instance may not run the
    // timer, and the customer may have closed the page. Orders are claimed once, so
    // a repeated webhook is harmless and the timer remains the fallback.
    try{await onPayment()}catch{console.warn('[checkout] Activation after payment will be retried')}
    res.json({received:true});
  });
}
