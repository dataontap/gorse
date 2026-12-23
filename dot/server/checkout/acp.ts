// The ChatGPT checkout that Gorse offered: same addresses, access key and responses.
import {createHash,randomUUID} from 'node:crypto';
import express,{Router,type Express,type NextFunction,type Request,type Response} from 'express';
import {rateLimit} from 'express-rate-limit';
import {sessionPool as pool} from '@shared/db';
import {getStripeSync,getUncachableStripeClient} from '../stripeClient';
import {currentPrice,earns,ensureStripe,live,noPlan,origin,productId} from './stripe';
import {carrierReady,findIdentity,reconcile} from './fulfill';

type Order=Record<string,any>;
export const id=(prefix:string,length:number)=>prefix+randomUUID().replace(/-/g,'').slice(0,length);
const problem=(res:Response,status:number,code:string,message:string,param?:string)=>
  res.status(status).json({type:status>=500?'processing_error':'invalid_request',code,message,...(param?{param}:{})});
export const load=async(orderId:string):Promise<Order|undefined>=>(await pool.query('SELECT * FROM dot_acp_orders WHERE id=$1 AND live=$2',[orderId,live])).rows[0];
const text=(value:unknown,max:number)=>typeof value==='string'&&value.trim()?value.trim().slice(0,max):null;
const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function product(){
  const {rows:[row]}=await pool.query('SELECT name,description,metadata FROM stripe.products WHERE id=$1 AND livemode=$2',[productId,live]);
  return {id:productId,name:row?.name||'eSIM Beta Access',description:row?.description||'',price_id:await currentPrice(),unit_amount:100,currency:'usd',
    recurring:false,metadata:row?.metadata||{},fulfillment_type:'digital'};
}

/** Bring a payment that Stripe already knows about into the order. */
export async function settle(order:Order){
  if(order.session_id&&order.state==='open'){
    await (await getStripeSync()).syncSingleEntity(order.session_id);
    await reconcile();
  }
  return (await load(order.id))!;
}
/** Close the payment page so it can no longer be paid. False means it was already used. */
async function close(order:Order){
  if(!order.session_id)return true;
  const stripe=await getUncachableStripeClient();
  const session=await stripe.checkout.sessions.retrieve(order.session_id);
  if(session.status==='open'){
    try{await stripe.checkout.sessions.expire(order.session_id)}catch{return false}
    return true;
  }
  return session.status==='expired';
}
export async function paymentPage(order:Order,client=getUncachableStripeClient):Promise<string|null>{
  const stripe=await client();
  const delivery=order.guest_attempt?order.confirmed_email:order.email;
  if(order.session_id){
    const existing=await stripe.checkout.sessions.retrieve(order.session_id);
    if(existing.status==='open'){
      if((order.guest_attempt||order.mcp_subject)&&(existing.client_reference_id!==order.id||existing.livemode!==live||
        existing.metadata?.source!==(order.guest_attempt?'mcp_guest':'acp_chatgpt')||existing.metadata?.acp_session_id!==order.id||
        existing.metadata?.product!==productId||(existing.customer_email?.toLowerCase()??null)!==delivery||existing.currency!=='usd'||existing.amount_total!==100))throw Error('Checkout mismatch');
      return existing.url;
    }
    if(order.guest_attempt||existing.status!=='expired')return null;
    const {rows:[next]}=await pool.query(`UPDATE dot_acp_orders SET attempt=attempt+1,session_id=NULL,price_id=$3,updated_at=now()
      WHERE id=$1 AND session_id=$2 AND state='open' RETURNING *`,[order.id,order.session_id,await currentPrice()]);
    if(!next)return null;
    order=next;
  }
  const session=await stripe.checkout.sessions.create({
    branding_settings:{icon:{type:'url',url:origin()+'/favicon.png'},display_name:'Dot',background_color:'#222222',button_color:'#509aff'},
    mode:'payment',payment_method_types:['card'],line_items:[{price:order.price_id,quantity:1}],adaptive_pricing:{enabled:false},
    ...(delivery?{customer_email:delivery}:{}),client_reference_id:order.id,
    custom_text:{submit:{message:`${noPlan} ${earns(100)}`}},
    success_url:order.guest_attempt?origin()+"/esim/thanks":`${origin()}/esim/success?session_id={CHECKOUT_SESSION_ID}&acp_session=${order.id}`,
    cancel_url:`${origin()}/?canceled=true&acp_session=${order.id}`,
    metadata:order.guest_attempt?{acp_session_id:order.id,source:'mcp_guest',product:productId}:{acp_session_id:order.id,source:'acp_chatgpt',product:productId,firebase_uid:'',user_email:order.email||''},
  },{idempotencyKey:`dot-acp-${order.id}-${order.attempt}`});
  if(session.livemode!==live||session.currency!=='usd'||session.amount_total!==100)throw Error('Checkout mismatch');
  const saved=await pool.query(`UPDATE dot_acp_orders SET session_id=$2,updated_at=now() WHERE id=$1 AND attempt=$3 AND state='open' AND (session_id IS NULL OR session_id=$2)`,[order.id,session.id,order.attempt]);
  if(!saved.rowCount){await stripe.checkout.sessions.expire(session.id).catch(()=>undefined);return null}
  return session.url;
}

async function present(order:Order){
  const item=await product();
  const option={type:'digital',id:'digital_instant',title:'Instant Delivery',subtitle:'Delivered immediately after purchase',subtotal:0,tax:0,total:0};
  const status=order.state==='open'?'ready_for_payment':order.state==='canceled'?'canceled':order.state==='issued'?'completed':'in_progress';
  const page=order.state==='open'?await paymentPage(order):null;
  return {
    id:order.id,payment_provider:{provider:'stripe',supported_payment_methods:['card']},status,currency:'usd',
    line_items:[{id:order.item_id,item:{id:productId,quantity:1},name:item.name,description:item.description,base_amount:100,discount:0,subtotal:100,tax:0,total:100}],
    totals:[{type:'items_base_amount',display_text:'Item(s) total',amount:100},{type:'subtotal',display_text:'Subtotal',amount:100},
      {type:'tax',display_text:'Tax',amount:0},{type:'total',display_text:'Total',amount:100}],
    fulfillment_options:[option],fulfillment_option_id:option.id,
    messages:order.state==='review'?[{type:'info',content_type:'plain',content:'Payment received. Activation needs a manual check. Do not pay again; contact support@dotmobile.app.'}]:[],
    links:[{type:'terms_of_use',url:`${origin()}/terms`},{type:'privacy_policy',url:`${origin()}/privacy`}],
    ...(page?{checkout_url:page}:{}),
    ...(order.address?{fulfillment_address:order.address}:{}),
    ...(order.first_name?{buyer:{first_name:order.first_name,last_name:order.last_name,email:order.email,...(order.phone?{phone_number:order.phone}:{})}}:{}),
    ...(order.paid_at?{order:{id:order.order_id,checkout_session_id:order.id,permalink_url:`${origin()}/me/plans`}}:{}),
  };
}

/** Read the buyer and items in both shapes the original API accepted. */
function readItems(body:any){
  const items=Array.isArray(body?.items)&&body.items.length?body.items:Array.isArray(body?.line_items)?body.line_items:[];
  return items.map((item:any)=>({id:item?.product_id??item?.id,quantity:item?.quantity??1}));
}
function invalidItems(res:Response,items:{id:unknown;quantity:unknown}[]){
  if(!items.length)return problem(res,400,'invalid','Items are required','$.line_items');
  const unknown=items.findIndex(item=>item.id!==productId);
  if(unknown>=0)return problem(res,400,'invalid',`Product ${String(items[unknown].id).slice(0,80)} not found`,`$.line_items[${unknown}].product_id`);
  if(items.length!==1||items[0].quantity!==1)return problem(res,400,'invalid','Only one eSIM can be bought at a time','$.line_items[0].quantity');
}
function readBuyer(buyer:any,current:Order={}){
  const parts=typeof buyer?.name==='string'?buyer.name.trim().split(/\s+/):[];
  return {
    email:text(buyer?.email,255)?.toLowerCase()??current.email??null,
    first_name:text(buyer?.first_name,100)??text(parts[0],100)??current.first_name??null,
    last_name:text(buyer?.last_name,100)??text(parts.slice(1).join(' '),100)??current.last_name??null,
    phone:text(buyer?.phone_number,50)??current.phone??null,
  };
}
// Settle this before payment, so an email that cannot receive an eSIM is never charged.
export async function emailBlocked(email:string){
  if(!live)return false;
  const {rows:[user]}=await pool.query('SELECT id,enabled,oxio_end_user_id FROM users WHERE lower(email)=$1',[email]);
  return Boolean(user&&!user.enabled || !user?.oxio_end_user_id&&(await findIdentity(user?.id||'',email)).status==='conflict');
}
async function emailProblem(res:Response,email:string|null){
  if(!email)return;
  if(!emailPattern.test(email))return problem(res,400,'invalid','A valid email is required','$.buyer.email');
  if(await emailBlocked(email))
    return problem(res,400,'invalid','This email cannot be used for a new eSIM. Please use a different email address.','$.buyer.email');
}

async function authenticate(req:Request,res:Response,next:NextFunction){
  const key=/^Bearer (.+)$/.exec(req.get('authorization')||'')?.[1]?.trim();
  if(!key)return problem(res,401,'unauthorized','Missing or invalid Authorization header');
  try{
    const {rows:[agent]}=await pool.query(`UPDATE dot_acp_keys SET last_used_at=now() WHERE key_hash=$1 AND active RETURNING name`,[createHash('sha256').update(key).digest('hex')]);
    if(!agent)return problem(res,401,'unauthorized','Invalid API key');
    res.locals.agent=agent.name;next();
  }catch{problem(res,503,'service_unavailable','Please try again shortly')}
}

export function acpCheckout(app:Express,webhookClient=getUncachableStripeClient){
  app.route('/stripe/webhook-acp/chatgpt_esim_a1b2c3d4e5f6')
    .get((_req,res)=>res.json({status:'acp_chatgpt_webhook_active',purpose:'ChatGPT eSIM purchases only'}))
    .post(express.raw({type:'application/json'}),async(req,res)=>{
      const secret=process.env.STRIPE_ACP_WEBHOOK_SECRET, signature=req.get('stripe-signature');
      if(!secret)return res.status(500).json({error:'ACP webhook secret not configured'});
      if(!signature||!Buffer.isBuffer(req.body))return res.status(400).json({error:'Missing webhook signature'});
      let event;
      try{event=(await webhookClient()).webhooks.constructEvent(req.body,signature,secret)}
      catch{return res.status(400).json({error:'Invalid signature'})}
      if(event.livemode!==live||event.type!=='checkout.session.completed'&&event.type!=='checkout.session.async_payment_succeeded'&&event.type!=='checkout.session.expired'&&event.type!=='checkout.session.async_payment_failed')return res.json({status:'ignored',event_type:event.type});
      const {metadata,id:sessionId}=event.data.object;
      if(metadata?.source!=='acp_chatgpt'&&metadata?.source!=='mcp_guest')return res.json({status:'ignored',source:metadata?.source||''});
      try{
        await ensureStripe();
        await (await getStripeSync()).syncSingleEntity(sessionId);
        if(event.type==='checkout.session.async_payment_failed'&&metadata.source==='mcp_guest'){
          await pool.query(`UPDATE dot_acp_orders o SET state='canceled',updated_at=now() FROM stripe.checkout_sessions s
            WHERE o.id=$1 AND o.session_id=$2 AND o.live=$3 AND o.guest_attempt IS NOT NULL AND o.state='open'
            AND s.id=o.session_id AND s.livemode=o.live AND s.payment_status='unpaid' AND s.status='complete'`,[metadata.acp_session_id,sessionId,live]);
        }
        await reconcile();
        res.json({status:'queued',event_id:event.id,acp_session_id:metadata.acp_session_id});
      }catch{res.status(500).json({status:'error',error:'failed to enqueue activation'})}
    });
  app.get('/buy/esim',(_req,res)=>res.redirect('/checkout'));

  const router=Router();
  router.use(rateLimit({windowMs:60000,limit:60,standardHeaders:true,legacyHeaders:false}),express.json({limit:'100kb'}));
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next()});
  router.get('/ping',(_req,res)=>res.json({status:'ok',message:'Dot ACP API is reachable',timestamp:new Date().toISOString()}));
  const handle=(run:(req:Request,res:Response)=>Promise<unknown>)=>async(req:Request,res:Response)=>{
    try{await ensureStripe();await run(req,res)}
    catch(error){console.warn('[acp] Request failed:',error instanceof Error?error.message:'unknown');if(!res.headersSent)problem(res,503,'service_unavailable','Checkout is temporarily unavailable. Please try again.')}
  };
  const withOrder=(run:(order:Order,req:Request,res:Response)=>Promise<unknown>)=>handle(async(req,res)=>{
    const order=await load(req.params.id);
    return order&&!order.guest_attempt&&!order.mcp_subject?run(order,req,res):problem(res,404,'not_found','Session not found');
  });
  router.get('/catalog/products',handle(async(_req,res)=>res.json({products:[await product()],count:1})));
  router.use(authenticate);
  router.get('/auth/test',(_req,res)=>res.json({success:true,message:'Authentication successful',agent:{agent_name:res.locals.agent,is_active:true,rate_limit:60}}));
  router.post('/catalog/refresh',handle(async(_req,res)=>{await product();res.json({status:'ok',products_loaded:1})}));

  router.post('/checkout_sessions',handle(async(req,res)=>{
    for(const name of ['Idempotency-Key','Request-Id']){const value=req.get(name);if(value)res.set(name,value)}
    const idempotency=text(req.get('Idempotency-Key'),128);
    const previous=async()=>idempotency?(await pool.query('SELECT * FROM dot_acp_orders WHERE idempotency_key=$1 AND live=$2 AND guest_attempt IS NULL AND mcp_subject IS NULL',[idempotency,live])).rows[0]:undefined;
    const repeated=await previous();
    if(repeated)return res.json(await present(await settle(repeated)));
    if(invalidItems(res,readItems(req.body)))return;
    if(live&&!carrierReady())throw Error('Carrier unavailable');
    const buyer=readBuyer(req.body?.buyer);
    if(await emailProblem(res,buyer.email))return;
    const {rows:[order]}=await pool.query(`INSERT INTO dot_acp_orders(id,item_id,order_id,idempotency_key,price_id,live,email,first_name,last_name,phone,address)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(idempotency_key) DO NOTHING RETURNING *`,
      [id('acp_cs_',24),id('li_',16),id('acp_ord_',20),idempotency,await currentPrice(),live,buyer.email,buyer.first_name,buyer.last_name,buyer.phone,
        req.body?.fulfillment_address?JSON.stringify(req.body.fulfillment_address):null]);
    if(!order)return res.json(await present((await previous())!));
    res.status(201).json(await present(order));
  }));
  router.get('/checkout_sessions/:id',withOrder(async(order,_req,res)=>res.json(await present(await settle(order)))));
  router.post('/checkout_sessions/:id',withOrder(async(found,req,res)=>{
    const order=await settle(found);
    if(order.state!=='open')return problem(res,400,'invalid','Cannot update completed or canceled session');
    if((req.body?.items||req.body?.line_items)&&invalidItems(res,readItems(req.body)))return;
    const buyer=readBuyer(req.body?.buyer,order);
    if(buyer.email!==order.email){
      if(await emailProblem(res,buyer.email))return;
      // The open payment page has the old email, so replace it.
      if(!await close(order))return problem(res,400,'invalid','Cannot update completed or canceled session');
    }
    const {rows:[updated]}=await pool.query(`UPDATE dot_acp_orders SET email=$2,first_name=$3,last_name=$4,phone=$5,address=coalesce($6,address),
      attempt=attempt+CASE WHEN email IS DISTINCT FROM $2 THEN 1 ELSE 0 END,session_id=CASE WHEN email IS DISTINCT FROM $2 THEN NULL ELSE session_id END,updated_at=now()
      WHERE id=$1 AND state='open' AND session_id IS NOT DISTINCT FROM $7 RETURNING *`,[order.id,buyer.email,buyer.first_name,buyer.last_name,buyer.phone,
        req.body?.fulfillment_address?JSON.stringify(req.body.fulfillment_address):null,order.session_id]);
    if(!updated)return problem(res,409,'invalid','This session changed. Please try again.');
    res.json(await present(updated));
  }));
  router.post('/checkout_sessions/:id/cancel',withOrder(async(found,_req,res)=>{
    const order=await settle(found);
    if(order.state==='canceled')return res.json(await present(order));
    if(order.state!=='open'||!await close(order))return problem(res,405,'invalid','Cannot cancel completed session');
    const {rows:[canceled]}=await pool.query(`UPDATE dot_acp_orders SET state='canceled',updated_at=now() WHERE id=$1 AND state='open' AND session_id IS NOT DISTINCT FROM $2 RETURNING *`,[order.id,order.session_id]);
    if(!canceled)return problem(res,409,'invalid','This session changed. Please try again.');
    res.json(await present(canceled));
  }));
  // Gorse never took a payment this way. Customers pay on the Stripe page instead.
  router.post('/checkout_sessions/:id/complete',withOrder(async(_order,_req,res)=>problem(res,400,'invalid','Open checkout_url to pay for this session')));
  router.use((_req,res)=>problem(res,404,'not_found','Not found'));
  app.use('/acp',router);
}
