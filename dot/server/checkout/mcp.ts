// ChatGPT tools for buying the US$1 eSIM. Clerk signs the customer in, and every
// tool works only on that customer's own orders.
import express,{type Express,type Request,type Response} from 'express';
import {ipKeyGenerator,rateLimit} from 'express-rate-limit';
import {createHash} from 'node:crypto';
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
const metadataPath='/.well-known/oauth-protected-resource'+mcpPath;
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
    const found=data.find(app=>app.name===clientName&&!app.dynamicallyRegistered)??
      await clerkClient.oauthApplications.create({name:clientName,redirectUris,scopes:scopes.join(' '),public:true});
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
const status=(order:Order)=>order.revoked_at?'refunded':order.state==='open'?'awaiting_payment':order.state==='canceled'?'canceled':
  order.state==='review'?'needs_review':order.state!=='issued'?'preparing_esim':!order.emailed_at?'sending_email':'access_email_sent';
const explain:Record<string,string>={
  awaiting_payment:'Payment has not been confirmed yet. Pay on the Stripe page to continue.',
  preparing_esim:'Payment confirmed. The eSIM is being prepared.',
  sending_email:'The eSIM is ready and the email with the private link is on its way.',
  access_email_sent:'The email with the private eSIM link was sent.',
  needs_review:'Payment received, but activation needs a manual check. Do not pay again. Contact support@dotmobile.app.',
  refunded:'This payment was refunded or disputed, so the eSIM link no longer works.',
  canceled:'This order was canceled.',
};
const mask=(email:string)=>email.replace(/^(.).*(@.*)$/,'$1***$2');
const iso=(value:Date|null)=>value?.toISOString()??null;
const describe=(order:Order,checkoutUrl:string|null=null)=>({order_id:order.id,status:status(order),message:explain[status(order)],
  checkout_url:checkoutUrl,amount:100,currency:'usd',dotm_reward:rewardAmount(100),email:mask(order.email),created_at:iso(order.created_at)!,paid_at:iso(order.paid_at),
  access_email_sent_at:iso(order.emailed_at),access_link_expires_at:iso(order.access_expires_at),access_link_used:Boolean(order.access_used_at),test_mode:!live});
const own=async(customer:Customer,orderId?:string):Promise<Order|undefined>=>(await pool.query(`SELECT * FROM dot_acp_orders WHERE mcp_subject=$1 AND live=$2
  AND ($3::text IS NULL OR id=$3) ORDER BY created_at DESC LIMIT 1`,[customer.subject,live,orderId??null])).rows[0];

export async function createCheckout(customer:Customer){
  if(live&&!carrierReady())throw Error('Carrier unavailable');
  const unfinished=async()=>(await pool.query(`SELECT * FROM dot_acp_orders WHERE mcp_subject=$1 AND live=$2 AND state NOT IN ('issued','canceled')`,[customer.subject,live])).rows[0];
  // The same request twice returns the same order and payment page.
  let order=await unfinished();
  if(order)order=await settle(order);
  if(!order||['issued','canceled'].includes(order.state)){
    // It was paid a moment ago. Report that instead of opening another payment.
    if(order?.state==='issued')return describe(order);
    if(await emailBlocked(customer.email))return null;
    await pool.query(`INSERT INTO dot_acp_orders(id,item_id,order_id,price_id,live,email,first_name,last_name,mcp_subject) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
      [id('acp_cs_',24),id('li_',16),id('acp_ord_',20),await currentPrice(),live,customer.email,customer.firstName,customer.lastName,customer.subject]);
    order=await unfinished();
    if(!order)throw Error('Order changed');
  }
  const page=order.state==='open'?await paymentPage(order):null;
  return describe((await load(order.id))!,page);
}
export async function orderStatus(customer:Customer,orderId?:string,reversed=paymentReversed){
  const found=await own(customer,orderId);
  if(!found)return null;
  const order=await settle(found);
  await revokeIfReversed(order as any,reversed);
  return describe((await load(order.id))!);
}
export async function resendEmail(customer:Customer,orderId:string){
  const order=await own(customer,orderId);
  if(!order)return null;
  await revokeIfReversed(order as any);
  const result=await resendAccess(order.id);
  if(result==='queued')await sendAccessEmails();
  const current=(await load(order.id))!;
  const message={queued:current.revoked_at?explain.refunded:current.emailed_at?'A new private link was emailed. The earlier link no longer works.':'The email could not be sent right now. It will be retried automatically.',
    recent:'An email was sent less than two minutes ago. Check the inbox and spam folder first.',
    limit:'This order has reached its email limit. Contact support@dotmobile.app.',
    unavailable:explain[status(current)]}[result];
  return {order_id:current.id,sent:result==='queued'&&Boolean(current.emailed_at),message,email:mask(current.email),access_link_expires_at:iso(current.access_expires_at)};
}

const orderShape={order_id:z.string(),status:z.enum(['awaiting_payment','preparing_esim','sending_email','access_email_sent','needs_review','refunded','canceled']),message:z.string(),
  checkout_url:z.string().nullable(),amount:z.number().int(),currency:z.string(),dotm_reward:z.string(),email:z.string(),created_at:z.string(),paid_at:z.string().nullable(),
  access_email_sent_at:z.string().nullable(),access_link_expires_at:z.string().nullable(),access_link_used:z.boolean(),test_mode:z.boolean()};
const orderId=z.string().regex(/^acp_cs_[a-f0-9]{24}$/).describe('The order_id returned by create_checkout');
export function toolServer(customer:Customer){
  const server=new McpServer({name:'dot-esim',version:'1.0.0'},{instructions:'Sells one Dot eSIM profile for US$1.00 with no data plan. The customer pays on Stripe, never in chat. Only get_order_status can confirm a payment. Each purchase also earns the number of DOTM tokens in dotm_reward, sent automatically to the customer\'s Dot wallet, shown at gorse.dotmobile.app/me/billing. Activation codes are sent by email and are never shown here.'});
  const security={securitySchemes:[{type:'oauth2',scopes}]};
  const answer=(data:Record<string,unknown>|null,missing:string)=>data?{structuredContent:data,content:[{type:'text' as const,text:JSON.stringify(data)}]}:{isError:true,content:[{type:'text' as const,text:missing}]};
  const safely=async(run:()=>Promise<ReturnType<typeof answer>>)=>{
    try{await ensureStripe();return await run()}
    catch(error){console.warn('[esim-mcp] Tool failed:',error instanceof Error?error.message:'unknown');return answer(null,'Dot checkout is temporarily unavailable. Please try again. You have not been charged by this request.')}
  };
  server.registerTool('get_products',{title:'Get eSIM products',description:'Use this to see the Dot eSIM for sale, its price and what is included.',inputSchema:{},
    outputSchema:{products:z.array(z.object({id:z.string(),name:z.string(),description:z.string(),amount:z.number().int(),currency:z.string(),dotm_reward:z.string(),recurring:z.boolean(),includes_data_plan:z.boolean(),delivery:z.string()})),test_mode:z.boolean()},
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},_meta:security},
    ()=>safely(async()=>{const item=await product();return answer({products:[{id:item.id,name:'Dot eSIM profile',description:noPlan,amount:item.unit_amount,currency:item.currency,dotm_reward:rewardAmount(item.unit_amount),recurring:false,includes_data_plan:false,delivery:'Private single-use link by email after payment'}],test_mode:!live},'')}));
  server.registerTool('create_checkout',{title:'Create eSIM checkout',description:'Use this when the customer wants to buy one Dot eSIM profile for US$1.00. Returns a Stripe payment page; it does not charge anyone. The eSIM goes to the signed-in email address. Repeating the request returns the same unfinished order.',
    inputSchema:{product_id:z.literal('esim_beta').describe('Product id from get_products')},outputSchema:orderShape,
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true},_meta:security},
    ()=>safely(async()=>answer(await createCheckout(customer),'This email address cannot be used for a new eSIM. Sign in with a different one or contact support@dotmobile.app.')));
  server.registerTool('get_order_status',{title:'Get eSIM order status',description:'Use this to check whether an eSIM order was paid, prepared and emailed. Leave out order_id for the latest order.',
    inputSchema:{order_id:orderId.optional()},outputSchema:orderShape,
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},_meta:security},
    ({order_id})=>safely(async()=>answer(await orderStatus(customer,order_id),'No matching order was found for this account.')));
  server.registerTool('resend_access_email',{title:'Resend eSIM email',description:'Use this when the customer did not get the eSIM email, or the link expired or was already used. Emails a new private link to the address on the order and turns off the earlier link.',
    inputSchema:{order_id:orderId},outputSchema:{order_id:z.string(),sent:z.boolean(),message:z.string(),email:z.string(),access_link_expires_at:z.string().nullable()},
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:true},_meta:security},
    ({order_id})=>safely(async()=>answer(await resendEmail(customer,order_id),'No matching order was found for this account.')));
  return server;
}

export function esimMcp(app:Express){
  const metadata=(_req:Request,res:Response)=>res.set('Cache-Control','no-store').json({resource:origin()+mcpPath,authorization_servers:[issuer()],scopes_supported:scopes,
    bearer_methods_supported:['header'],resource_name:'Dot eSIM',resource_policy_uri:origin()+'/privacy',resource_tos_uri:origin()+'/terms'});
  app.get(metadataPath,metadata);
  // The issuer has a path, so clients look here first. Serve Clerk's own answer.
  for(const kind of ['oauth-authorization-server','openid-configuration'])app.get(`/.well-known/${kind}/api/__clerk`,async(_req,res)=>{
    try{
      const reply=await fetch(`${issuer()}/.well-known/${kind}`,{signal:AbortSignal.timeout(10000)});
      if(!reply.ok)throw Error();
      res.set('Cache-Control','no-store').json(await reply.json());
    }catch{res.sendStatus(503)}
  });
  // What an operator enters in ChatGPT. A public client's ID is not a secret.
  app.get(mcpPath+'/setup',rateLimit({windowMs:60000,limit:20}),async(_req,res)=>{
    res.set('Cache-Control','no-store');
    try{res.json({endpoint:origin()+mcpPath,transport:'streamable-http',authentication:'oauth2',client_id:await oauthClient(),client_secret:null,token_endpoint_auth_method:'none',pkce:'S256',scopes,redirect_uris:redirectUris,authorization_server:issuer(),test_mode:!live})}
    catch{res.sendStatus(503)}
  });
  const limited=(limit:number,keyGenerator:(req:Request)=>string)=>rateLimit({windowMs:60000,limit,keyGenerator,standardHeaders:true,legacyHeaders:false});
  app.post(mcpPath,limited(300,req=>ipKeyGenerator(req.ip||'')),limited(60,req=>createHash('sha256').update(req.get('authorization')||'none').digest('hex')),express.json({limit:'64kb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const token=/^Bearer (\S{10,4096})$/i.exec(req.get('authorization')||'')?.[1];
    let customer:Customer|null;
    try{customer=token?await signedIn(token):null}
    catch{return res.status(503).json({error:'temporarily_unavailable'})}
    if(!customer){
      res.set('WWW-Authenticate',`Bearer resource_metadata="${origin()}${metadataPath}", scope="${scopes.join(' ')}"${token?', error="invalid_token"':''}`);
      return res.status(401).json({error:'unauthorized'});
    }
    const server=toolServer(customer), transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
    res.on('close',()=>{void transport.close();void server.close()});
    try{await server.connect(transport);await transport.handleRequest(req,res,req.body)}
    catch{if(!res.headersSent)res.status(500).json({error:'mcp_unavailable'})}
  });
  app.all(mcpPath,(_req,res)=>res.set('Allow','POST').sendStatus(405));
}
