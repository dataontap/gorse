import { GLOBAL_PAYG_URL } from '@shared/agent-links';
import {address,attemptId,attemptHash,checkoutKey,guestCheckout} from './guest';
import express,{type Express,type Request,type Response} from 'express';
import {ipKeyGenerator,rateLimit} from 'express-rate-limit';
import {randomUUID,createHash} from 'node:crypto';
import {clerkClient} from '@clerk/express';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {sessionPool as pool} from '@shared/db';
import {rewardAmount} from '@shared/rewards';
import {clerkIssuer,loadVerifiedClerkProfile} from '../clerk-auth';
import {emailBlocked,id,load,paymentPage,product,settle} from './acp';
import {paymentReversed,resendAccess,revokeIfReversed,sendAccessEmails} from './access';
import {carrierReady} from './fulfill';
import {currentPrice,ensureStripe,live,noPlan,origin} from './stripe';

export const mcpPath='/mcp/esim';
const scopes=['openid','email','profile'];
// Order support only: nothing for sale and no payment links. Off unless DOT_ESIM_SUPPORT_MCP=enabled.
export const supportPath='/mcp/esim-support';
const metadataFor=(path:string)=>'/.well-known/oauth-protected-resource'+path;
const clientName='Dot eSIM for ChatGPT';
const redirectUris=['https://chatgpt.com/connector_platform_oauth_redirect'];
// Published sites reach Clerk through their own address, and tokens name that address.
const issuer=()=>live?origin()+'/api/__clerk':clerkIssuer();

let clientId:string|undefined;
/** The one sign-in client this server accepts. It is public (PKCE), so there is no secret to store. */
export async function oauthClient(){
  if(clientId)return clientId;
  const lock=await pool.connect();
  try{
    await lock.query('BEGIN');
    await lock.query(`SELECT pg_advisory_xact_lock(hashtext('dot-esim-mcp-client'))`);
    const {data}=await clerkClient.oauthApplications.list({nameQuery:clientName,limit:100});
    const found=data.find(app=>app.name===clientName&&!app.dynamicallyRegistered);
    if(!found)throw Error('Existing OAuth client required');
    clientId=found.clientId;
    return clientId;
  }finally{await lock.query('ROLLBACK').catch(()=>undefined);lock.release()}
}

export type Customer={subject:string;email:string;firstName:string|null;lastName:string|null};
async function signedIn(token:string):Promise<Customer|null>{
  let access;
  try{access=await clerkClient.idPOAuthAccessToken.verify(token)}
  catch(error){
    const status=(error as {status?:number}).status;
    if(status&&status>=500||status===429)throw error;
    return null;
  }
  if(access.revoked||access.expired||access.clientId!==await oauthClient()||!access.subject?.startsWith('user_')||!access.scopes.includes('email'))return null;
  try{
    const profile=await loadVerifiedClerkProfile(access.subject);
    return {subject:access.subject,email:profile.email,firstName:profile.firstName??null,lastName:profile.lastName??null};
  }catch(error){if((error as {status?:number}).status! >=500)throw error;return null}
}

type Order=Record<string,any>;
export const status=(order:Order)=>order.revoked_at?'refunded':order.guest_attempt?
  order.state==='open'?'pending_payment':order.state==='canceled'?'expired':order.state==='paid'?'paid':
  order.state==='review'||(!order.emailed_at&&order.email_attempts>=14)?'needs_review':order.emailed_at?'access_email_sent':'provisioning':
  order.state==='open'?'awaiting_payment':order.state==='canceled'?'canceled':
  order.state==='review'?'needs_review':order.state!=='issued'?'preparing_esim':!order.emailed_at?'sending_email':'access_email_sent';
const explain:Record<string,string>={
  pending_payment:'Stripe has not confirmed payment yet. If you submitted payment, do not pay again.',
  expired:'The unpaid checkout expired.',
  paid:'Payment confirmed. Your eSIM is queued. Do not pay again.',
  provisioning:'Payment confirmed. We are preparing your eSIM or delivery email. Do not pay again.',
  awaiting_payment:'Payment has not been confirmed yet. Pay on the Stripe page to continue.',
  preparing_esim:'Payment confirmed. The eSIM is being prepared.',
  sending_email:'The eSIM is ready and the email with the private link is on its way.',
  access_email_sent:'The eSIM email was sent. The customer can open the QR code in the Dot app by signing in with the delivery email.',
  needs_review:'Payment received, but activation needs a manual check. Do not pay again. Contact support@dotmobile.app.',
  refunded:'This payment was refunded or disputed, so the eSIM link no longer works.',
  canceled:'This order was canceled.',
};
const explainSupport:Record<string,string>={...explain,
  pending_payment:'Payment has not been confirmed yet. If you submitted payment, do not pay again.',
  awaiting_payment:'Payment has not been confirmed yet. If you submitted payment, do not pay again.',
  expired:'The order expired before payment was confirmed.',
};
const mask=(email:string)=>email.replace(/^(.).*(@.*)$/,'$1***$2');
const iso=(value:Date|null)=>value?.toISOString()??null;
const describe=(order:Order,checkoutUrl:string|null=null)=>({order_id:order.id,status:status(order),message:explain[status(order)],
  checkout_url:checkoutUrl,amount:100,currency:'usd',dotm_reward:rewardAmount(100),email:order.guest_attempt?'withheld':mask(order.email),created_at:iso(order.created_at)!,paid_at:iso(order.paid_at),
  access_email_sent_at:iso(order.emailed_at),access_link_expires_at:iso(order.access_expires_at),access_link_used:Boolean(order.access_used_at),test_mode:!live});
// Clerk has verified the customer's email, so a guest order sent to it is theirs.
const own=async(customer:Customer,orderId?:string):Promise<Order|undefined>=>(await pool.query(`SELECT o.* FROM dot_acp_orders o
  WHERE o.live=$2 AND ($3::text IS NULL OR o.id=$3) AND (
    (guest_attempt IS NULL AND mcp_subject=$1) OR
    (guest_attempt IS NOT NULL AND EXISTS (SELECT 1 FROM dot_guest_customers g WHERE g.id=o.guest_id AND g.email=$4)) OR
    (guest_attempt IS NOT NULL AND $3 IS NOT NULL AND confirmed_email=$4 AND guest_id IS NULL))
    ORDER BY o.created_at DESC LIMIT 1`,[customer.subject,live,orderId??null,customer.email.toLowerCase()])).rows[0];

export async function createCheckout(customer:Customer,pageFor=paymentPage,attempt?:string,email?:string){
  if(live&&!carrierReady())throw Error('Carrier unavailable');
  const requested=email===undefined?undefined:address.parse(email);
  customer={...customer,email:customer.email.toLowerCase()};
  const hash=attempt===undefined?null:attemptHash(attempt);
  const key=hash?checkoutKey(hash):null;
  if(key&&attempt){
    // Include pre-existing subject-scoped keys and guest attempts without a shared key.
    const legacy='mcp:'+createHash('sha256').update(customer.subject+':'+attempt.toLowerCase()).digest('hex');
    const {rows}=await pool.query(`SELECT * FROM dot_acp_orders WHERE live=$1 AND
      (idempotency_key=$2 OR guest_attempt=$3 OR (mcp_subject=$4 AND idempotency_key=$5))`,[live,key,hash,customer.subject,legacy]);
    if(rows.length>1)return null;
    const previous=rows[0];
    if(previous&&!previous.guest_attempt){
      if(previous.mcp_subject!==customer.subject||previous.email!==customer.email||requested&&requested!==previous.email)return null;
      const current=await settle(previous);
      return describe(current,current.state==='open'?await pageFor(current):null);
    }
    if(previous&&(!requested||requested===customer.email))return null;
  }
  if(requested&&requested!==customer.email)return guestCheckout(requested,attempt,pageFor);
  const unfinished=async()=>(await pool.query(`SELECT * FROM dot_acp_orders WHERE mcp_subject=$1 AND live=$2 AND state NOT IN ('issued','canceled')`,[customer.subject,live])).rows[0];
  let order=await unfinished();
  if(order){
    if(order.email!==customer.email)return null;
    order=await settle(order);
    if(key&&order.idempotency_key!==key){
      // Never reuse an unrelated payment page. Only a confirmed unpaid expiry
      // can free the subject's single unfinished slot for a new attempt.
      const closed=await pool.query(`UPDATE dot_acp_orders o SET state='canceled',updated_at=now()
        FROM stripe.checkout_sessions s WHERE o.id=$1 AND o.state='open' AND o.session_id=$2
        AND s.id=o.session_id AND s.livemode=o.live AND s.status='expired' AND s.payment_status='unpaid'`,
        [order.id,order.session_id]);
      if(!closed.rowCount)return null;
      order.state='canceled';
    }
    if(order.state==='issued')return describe(order);
  }
  if(!order||order.state==='canceled'){
    if(await emailBlocked(customer.email))return null;
    await pool.query(`INSERT INTO dot_acp_orders(id,item_id,order_id,price_id,live,email,first_name,last_name,mcp_subject,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
      [id('acp_cs_',24),id('li_',16),id('acp_ord_',20),await currentPrice(),live,customer.email,customer.firstName,customer.lastName,customer.subject,key]);
    order=await unfinished();
    if(!order)return null;
  }
  if(order.email!==customer.email||key&&order.idempotency_key!==key)return null;
  const page=order.state==='open'?await pageFor(order):null;
  return describe((await load(order.id))!,page);
}
export async function orderStatus(customer:Customer,orderId?:string,reversed=paymentReversed){
  const found=await own(customer,orderId);
  if(!found)return null;
  await settle(found);
  const order=await own(customer,found.id);
  if(!order)return null;
  await revokeIfReversed(order as any,reversed);
  return describe((await load(order.id))!);
}
export async function resendEmail(customer:Customer,orderId:string,reversed=paymentReversed,send:()=>Promise<unknown>=()=>sendAccessEmails(),text=explain){
  const order=await own(customer,orderId);
  if(!order)return null;
  await revokeIfReversed(order as any,reversed);
  const result=await resendAccess(order.id);
  if(result==='queued')await send();
  const current=(await load(order.id))!;
  const message={queued:current.revoked_at?text.refunded:current.emailed_at?'A new private link was emailed. The earlier link no longer works.':'The email could not be sent right now. It will be retried automatically.',
    recent:'An email was sent less than two minutes ago. Check the inbox and spam folder first.',
    limit:'This order has reached its email limit. Contact support@dotmobile.app.',
    unavailable:text[status(current)]}[result];
  return {order_id:current.id,sent:result==='queued'&&Boolean(current.emailed_at),message,email:current.guest_attempt?'withheld':mask(current.email),access_link_expires_at:iso(current.access_expires_at)};
}

const orderShape={order_id:z.string(),status:z.enum(['pending_payment','paid','provisioning','expired','awaiting_payment','preparing_esim','sending_email','access_email_sent','needs_review','refunded','canceled']),message:z.string(),
  checkout_url:z.string().nullable(),amount:z.number().int(),currency:z.string(),dotm_reward:z.string(),email:z.string(),created_at:z.string(),paid_at:z.string().nullable(),
  access_email_sent_at:z.string().nullable(),access_link_expires_at:z.string().nullable(),access_link_used:z.boolean(),test_mode:z.boolean()};
const orderId=z.string().regex(/^acp_cs_[a-f0-9]{24}$/).describe('The order reference, starting with acp_cs_');
// Having no order is a normal answer, not an error. A wrong reference and another customer's order look the same.
const noOrder='No order was found for this sign-in email. Orders appear only for the exact delivery email, including any + alias. An eSIM bought on the Dot website is shown on the Plans page after signing in there.';
const statusShape={...z.object(orderShape).partial().shape,order_found:z.boolean(),message:z.string()};
const supportShape={order_found:z.boolean(),message:z.string(),order_id:z.string().optional(),status:orderShape.status.optional(),
  access_email_sent_at:z.string().nullable().optional(),access_link_expires_at:z.string().nullable().optional()};
type Options={support?:boolean;reversed?:typeof paymentReversed;send?:()=>Promise<unknown>};
export function toolServer(customer:Customer|null,requestKey?:string,ready=ensureStripe,pageFor=paymentPage,{support=false,reversed=paymentReversed,send}:Options={}){
  const text=support?explainSupport:explain;
  const delivery='Confirm the activation address and pass it in email exactly, including any + alias, even when signed in. Never substitute a saved or payer email. Ask for corrections to invalid addresses. Omit email only for confirmed verified-account delivery when signed in or explicit Stripe collection as a guest. Grok is guest-only.';
  const dataGuide = `For add data or top-ups on an existing line, share only ${GLOBAL_PAYG_URL} (GLOBAL PAYG, 10 GB for US$20). Never call get_products or create_checkout for data or send an eSIM payment link. No data purchase in chat. Sign in on Dot's website with the exact line email including any + alias, not through the connector. Choose an eligible line and confirm payment there. Opening the link does not start payment. Never ask for sign-in codes or card details in chat. If intent is unclear, ask first.`;
  const server=new McpServer({name:'dot-esim',version:'1.1.0'},{instructions:support?'Help customers check an existing Dot eSIM order or request a replacement delivery email. Sign-in with the exact delivery email, including any + alias, is required. A sent email does not prove the eSIM is installed. Before a resend, ask: "Send a replacement to the original address and turn off the previous link?" Replacements go only to the original address. Never ask for credentials, codes, QR or private links, and never reveal whether an address has an account. If payment was submitted, never suggest paying again. For delays give the order reference and support@dotmobile.app.':`${dataGuide} For a new eSIM only: Offer one Dot eSIM profile for US$1.00 once, no plan or subscription. Call get_products first and reuse its private attempt_id on retries. Confirm price, no data and delivery choice explicitly before checkout. ${delivery} Guests need no login. Pay only on Stripe. Never ask for credentials, phone, device, QR or private links. A redirect is not payment proof. Never suggest paying again after payment. The delivery address owns the eSIM. No sign-in email changes. The order and eligible DOTM reward are added automatically. To check an order or resend its email, the customer signs in with that same address, including any + alias. Never reveal whether an address already has an account. Once paid, the customer opens the eSIM and QR code in the Dot app at ${origin()}/login?esim=1 with the delivery email and an emailed code; no password is needed. For delays contact support@dotmobile.app.`});
  const security={securitySchemes:[{type:'oauth2',scopes}]};
  const mixed={securitySchemes:[{type:'noauth'},...security.securitySchemes]};
  const challenge=()=>({isError:true,content:[{type:'text' as const,text:'Sign in to Dot to manage a verified order.'}],
    _meta:{'mcp/www_authenticate':[`Bearer resource_metadata="${origin()}${metadataFor(support?supportPath:mcpPath)}", scope="${scopes.join(' ')}"`]}});
  const answer=(data:Record<string,unknown>|null,missing:string)=>data?{structuredContent:data,content:[{type:'text' as const,text:JSON.stringify(data)}]}:{isError:true,content:[{type:'text' as const,text:missing}]};
  const safely=async(run:()=>Promise<ReturnType<typeof answer>>)=>{
    try{await ready();return await run()}
    catch(error){console.warn('[esim-mcp] Tool failed');return answer(null,support?'Order support is temporarily unavailable. Please try again.':'Dot checkout is temporarily unavailable. Please try again. You have not been charged by this request.')}
  };
  if(!support){
  server.registerTool('get_products',{title:'Get eSIM products',description:'Use this to see the Dot eSIM for sale, its price and what is included.',inputSchema:{},
    outputSchema:{attempt_id:z.string(),products:z.array(z.object({id:z.string(),name:z.string(),description:z.string(),amount:z.number().int(),currency:z.string(),dotm_reward:z.string(),recurring:z.boolean(),includes_data_plan:z.boolean(),delivery:z.string()})),test_mode:z.boolean()},
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},_meta:mixed},
    ()=>safely(async()=>{const item=await product();return answer({attempt_id:randomUUID(),products:[{id:item.id,name:'Dot eSIM profile',description:noPlan,amount:item.unit_amount,currency:item.currency,dotm_reward:rewardAmount(item.unit_amount),recurring:false,includes_data_plan:false,delivery:'In the Dot app after payment, opened from an email'}],test_mode:!live},'')}));
  server.registerTool('create_checkout',{title:'Create eSIM checkout',description:`Only after explicit confirmation: one US$1.00 Dot eSIM, no plan or subscription. ${delivery} Reuse the private attempt_id from get_products on every retry; do not display it.`,
    inputSchema:z.object({product_id:z.literal('esim_beta'),email:address.describe('Confirmed activation email, including any + alias').optional(),attempt_id:attemptId.optional()}).strict(),
    outputSchema:{...z.object(orderShape).partial().shape,order_id:orderShape.order_id,status:orderShape.status,checkout_url:orderShape.checkout_url,amount:orderShape.amount,currency:orderShape.currency},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true},_meta:mixed},
    ({email,attempt_id})=>safely(async()=>{
      const unavailable='Cannot open this checkout. If you submitted payment, do not pay again. Contact support@dotmobile.app.';
      if(customer)return answer(await createCheckout(customer,pageFor,attempt_id??requestKey,email),unavailable);
      return answer(await guestCheckout(email,attempt_id??requestKey,pageFor),unavailable);
    }));
  }
  server.registerTool('get_order_status',{title:'Get eSIM order status',description:'Use this to check whether an eSIM order was paid, prepared and emailed. Leave out order_id for the latest order. If there is no order, order_found is false.',
    inputSchema:z.object({order_id:orderId.optional()}).strict(),outputSchema:support?supportShape:statusShape,
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},_meta:security},
    ({order_id})=>!customer?challenge():safely(async()=>{
      const order=await orderStatus(customer,order_id,reversed);
      if(!order)return answer({order_found:false,message:noOrder},'');
      if(!support)return answer({order_found:true,...order},'');
      return answer({order_found:true,order_id:order.order_id,status:order.status,message:text[order.status],
        access_email_sent_at:order.access_email_sent_at,access_link_expires_at:order.access_link_expires_at},'');
    }));
  server.registerTool('resend_access_email',{title:'Resend eSIM email',description:'Obtain explicit confirmation to invalidate the previous link before requesting a resend. Use this when the customer did not get the eSIM email, or the link expired or was already used. Emails a new private link to the address on the order and turns off the earlier link.',
    inputSchema:z.object({order_id:orderId,confirm:z.literal(true)}).strict(),outputSchema:{order_id:z.string(),sent:z.boolean(),message:z.string(),...support?{}:{email:z.string().optional()},access_link_expires_at:z.string().nullable().optional()},
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:true},_meta:security},
    ({order_id})=>!customer?challenge():safely(async()=>{
      const result=await resendEmail(customer,order_id,reversed,send,text);
      if(!result)return answer({order_id,sent:false,message:noOrder},'');
      const {email,...rest}=result;
      return answer(support?rest:{...rest,email},'');
    }));
  return server;
}

export function esimMcp(app:Express){
  const metadata=(path:string)=>(_req:Request,res:Response)=>res.set('Cache-Control','no-store').json({resource:origin()+path,authorization_servers:[issuer()],scopes_supported:scopes,
    bearer_methods_supported:['header'],resource_name:'Dot eSIM',resource_policy_uri:origin()+'/privacy',resource_tos_uri:origin()+'/terms'});
  // The issuer has a path, so clients look here first. Serve Clerk's own answer.
  for(const kind of ['oauth-authorization-server','openid-configuration'])app.get(`/.well-known/${kind}/api/__clerk`,async(_req,res)=>{
    try{
      const reply=await fetch(`${issuer()}/.well-known/${kind}`,{signal:AbortSignal.timeout(10000)});
      if(!reply.ok)throw Error();
      res.set('Cache-Control','no-store').json(await reply.json());
    }catch{res.sendStatus(503)}
  });
  const mount=(path:string,support:boolean)=>{
  app.get(metadataFor(path),metadata(path));
  // What an operator enters in ChatGPT. A public client's ID is not a secret.
  app.get(path+'/setup',rateLimit({windowMs:60000,limit:20}),async(_req,res)=>{
    res.set('Cache-Control','no-store');
    try{res.json({endpoint:origin()+path,transport:'streamable-http',authentication:support?'oauth':'mixed',public_tools:support?[]:['get_products','create_checkout'],oauth_tools:['get_order_status','resend_access_email'],client_id:await oauthClient(),client_secret:null,token_endpoint_auth_method:'none',pkce:'S256',scopes,redirect_uris:redirectUris,authorization_server:issuer(),test_mode:!live})}
    catch{res.sendStatus(503)}
  });
  const limited=(limit:number,keyGenerator:(req:Request)=>string)=>rateLimit({windowMs:60000,limit,keyGenerator,standardHeaders:true,legacyHeaders:false});
  app.post(path,limited(300,req=>ipKeyGenerator(req.ip||'')),limited(60,req=>createHash('sha256').update(req.get('authorization')||ipKeyGenerator(req.ip||'')).digest('hex')),express.json({limit:'64kb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const token=/^Bearer (\S{10,4096})$/i.exec(req.get('authorization')||'')?.[1];
    let customer:Customer|null;
    try{customer=token?await signedIn(token):null}
    catch{return res.status(503).json({error:'temporarily_unavailable'})}
    if((support&&!customer)||(req.headers.authorization!==undefined&&!customer)||req.query.access_token!==undefined||req.headers['x-api-key']!==undefined){
      res.set('WWW-Authenticate',`Bearer resource_metadata="${origin()}${metadataFor(path)}", scope="${scopes.join(' ')}"${token?', error="invalid_token"':''}`);
      return res.status(401).json({error:'unauthorized'});
    }
    const server=toolServer(customer,req.get('Idempotency-Key'),undefined,undefined,{support}), transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
    // The SDK serializes extension fields only inside _meta. Mirror on the wire
    // for clients reading the top-level Apps SDK descriptor.
    const send=transport.send.bind(transport);
    transport.send=(message,options)=>{
      if('result' in message&&Array.isArray(message.result.tools)){
        for(const tool of message.result.tools)tool.securitySchemes=tool._meta.securitySchemes;
      }
      return send(message,options);
    };
    res.on('close',()=>{void transport.close();void server.close()});
    try{await server.connect(transport);await transport.handleRequest(req,res,req.body)}
    catch{if(!res.headersSent)res.status(500).json({error:'mcp_unavailable'})}
  });
  app.all(path,(_req,res)=>res.set('Allow','POST').sendStatus(405));
  };
  mount(mcpPath,false);
  if(process.env.DOT_ESIM_SUPPORT_MCP==='enabled')mount(supportPath,true);
}
