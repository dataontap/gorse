// Support sends a customer a link to pay for 10 GB, with a discount if they choose.
// The offer belongs to one account, so the link is useless to anyone else.
import {sessionPool as pool} from '@shared/db';
import {PAYG_DISCOUNTS,paygCents,paygPriceLabel} from '@shared/payg-offer';
import {GLOBAL_PAYG_PATH} from '@shared/agent-links';
import {live,origin} from './stripe';

export class OfferError extends Error{constructor(message:string,public statusCode:number){super(message)}}
export type Offer={id:string;percent:number;cents:number;expiresAt:string};

/** The newest offer, until it expires or the customer pays for any 10 GB after it was made. */
export async function activeOffer(userId:string):Promise<Offer|null>{
  const {rows:[offer]}=await pool.query(`SELECT f.id,f.percent,f.expires_at FROM
    (SELECT * FROM dot_payg_offers WHERE user_id=$1 AND live=$2 ORDER BY created_at DESC LIMIT 1) f
    WHERE f.expires_at>now() AND NOT EXISTS (SELECT 1 FROM dot_payg_orders o WHERE o.user_id=f.user_id AND o.live=f.live AND o.paid_at>=f.created_at)`,[userId,live]);
  return offer?{id:offer.id,percent:offer.percent,cents:paygCents(offer.percent),expiresAt:new Date(offer.expires_at).toISOString()}:null;
}

/** What support sees: the link waiting for payment, and how the last purchase is going. */
export async function offerStatus(userId:string){
  const {rows:[order]}=await pool.query(`SELECT state,amount_cents,paid_at FROM dot_payg_orders WHERE user_id=$1 AND live=$2 AND state<>'open' ORDER BY created_at DESC LIMIT 1`,[userId,live]);
  return {offer:await activeOffer(userId),url:origin()+GLOBAL_PAYG_PATH,test:!live,
    order:order?{state:order.state as string,cents:order.amount_cents as number,paidAt:order.paid_at}:null};
}

export async function createOffer(actor:{id:string;role:string},userId:string,percent:unknown){
  if(!PAYG_DISCOUNTS.includes(percent as any))throw new OfferError('Choose one of the listed discounts.',400);
  if(actor.id===userId)throw new OfferError('You cannot make a payment link for your own account.',403);
  const {rows:[target]}=await pool.query('SELECT enabled FROM users WHERE id=$1',[userId]);
  if(!target)throw new OfferError('User not found',404);
  if(!target.enabled)throw new OfferError('This account is turned off, so the customer cannot pay.',409);
  const {rows:[busy]}=await pool.query(`SELECT state FROM dot_payg_orders WHERE user_id=$1 AND live=$2 AND state NOT IN ('open','issued')`,[userId,live]);
  if(busy)throw new OfferError(busy.state==='review'?'This customer already paid, but adding the data needs a manual check. Ask an admin before they pay again.':'This customer already paid and the data is being added.',409);
  if(live){
    const {rowCount}=await pool.query(`SELECT 1 FROM oxio_lines WHERE user_id=$1 AND archived_at IS NULL AND oxio_environment='production' AND upper(status) IN ('ACTIVE','ACTIVATED') LIMIT 1`,[userId]);
    if(!rowCount)throw new OfferError('This customer has no active line to add data to.',409);
  }
  await pool.query('INSERT INTO dot_payg_offers(user_id,live,percent,actor_id,actor_role) VALUES($1,$2,$3,$4,$5)',[userId,live,percent,actor.id,actor.role]);
  return {...await offerStatus(userId),price:paygPriceLabel(paygCents(percent as number))};
}
