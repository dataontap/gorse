import express, {type Express} from 'express';
import {runMigrations} from 'stripe-replit-sync';
import {getDatabaseUrl} from '@shared/database-url';
import {sessionPool} from '@shared/db';
import {getStripeSync,getUncachableStripeClient} from '../stripeClient';

export const live=process.env.NODE_ENV==='production';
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
  const product=await stripe.products.retrieve('esim_beta');
  if(!product.active || product.livemode!==live)throw Error('Product mode mismatch');
  await runMigrations({databaseUrl:getDatabaseUrl()});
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
    WHERE s.id='esim_beta' AND p.id=s.default_price AND p.active AND s.active AND p.livemode=$1 AND s.livemode=$1
    AND p.currency='cad' AND p.unit_amount=100 AND p.type='one_time'`,[live]);
  if(rows.length!==1)throw Error('No single active CAD price');
  return rows[0].id;
}
export function stripeWebhook(app:Express){
  app.post('/api/stripe/webhook',express.raw({type:'application/json'}),async(req,res)=>{
    const signature=req.get('stripe-signature');
    if(!signature||!Buffer.isBuffer(req.body))return res.sendStatus(400);
    if(!syncReady)return res.sendStatus(503);
    try{await (await getStripeSync()).processWebhook(req.body,signature);res.json({received:true})}
    catch{res.sendStatus(400)}
  });
}
