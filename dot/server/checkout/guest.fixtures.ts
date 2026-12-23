// Invoked at the end of test-checkout.sh, on the disposable socket only.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import express from 'express';
import Stripe from 'stripe';
import {sessionPool as pool} from '@shared/db';
import {guestCheckout} from './guest';
import {acpCheckout,paymentPage} from './acp';
import {toolServer,esimMcp,orderStatus,resendEmail,status} from './mcp';
import {acceptAcpPayments,issueAcpLine,issueAcpPaid} from './fulfill';
import {redeem,resendAccess,sandboxLine,sendAccessEmail,sendAccessEmails} from './access';
import {verifiedEmailProfile} from '../clerk-auth';
import {recordRewards} from './rewards';
import {createWallets} from './wallets';

export async function guestFixtures(){
  assert.match(new URL(process.env.DOT_DATABASE_URL!).searchParams.get('host')||'',/^\/tmp\/dot-checkout-test\./);
  const sql=(q:string,args:unknown[]=[])=>pool.query(q,args);
  const row=async(id:string)=>(await sql('select * from dot_acp_orders where id=$1',[id])).rows[0];
  const paid=async()=>false;
  const sessions=new Map<string,any>();
  const stripe:any={checkout:{sessions:{create:async(params:any,{idempotencyKey:key}:any)=>{
    const id='cs_'+params.client_reference_id;
    assert.equal(key,'dot-acp-'+params.client_reference_id+'-1');
    assert.deepEqual(params.line_items,[{price:'testprice',quantity:1}]);assert.equal(params.mode,'payment');
    assert.deepEqual(params.metadata,{source:'mcp_guest',product:'esim_beta',acp_session_id:params.client_reference_id});
    const record={...params,id,url:'https://checkout.example.test/'+id,status:'open',amount_total:100,amount_subtotal:100,currency:'usd',livemode:false};
    if(sessions.has(id))assert.deepEqual(sessions.get(id),record);
    sessions.set(id,record);return record;
  },retrieve:async(id:string)=>sessions.get(id)}}};
  const start=(email?:string,key=randomUUID())=>guestCheckout(email,key,o=>paymentPage(o,async()=>stripe));
  const email='new+dot@example.test',attempt=randomUUID();
  await assert.rejects(start('not-an-address'));
  const [one,two]=await Promise.all([start(email,attempt),start(email,attempt)]);
  assert.deepEqual(one,two);assert.equal(sessions.size,1);assert.ok(one);
  const id=one.order_id;
  assert.deepEqual(one,{order_id:id,checkout_url:'https://checkout.example.test/cs_'+id,amount:100,currency:'usd',status:'pending_payment'});
  assert.equal(await start('other@example.test',attempt),null);
  const abandoned=(await start(email))!.order_id;
  assert.notEqual(id,abandoned);
  const existing=(await start('known@example.test'))!.order_id;
  const collect=(await start())!.order_id;
  assert.equal(sessions.get('cs_'+collect).customer_email,undefined);
  const mismatch=(await start(email))!.order_id;
  const fixture=async(key:string,delivery:string,overrides={})=>{
    const session='cs_'+key;
    const data={...sessions.get(session),customer_details:{email:delivery},payment_status:'paid',status:'complete',payment_intent:'pi_'+key,...overrides};
    for(const [table,item] of [['checkout_sessions',data],['checkout_session_line_items',{id:'li_'+key,checkout_session:session,price:'testprice',quantity:1,amount_total:100,currency:'usd'}]])
      await sql(`insert into stripe.${table} (_account_id,_raw_data,_updated_at) values ('test',$1,now())`,[JSON.stringify(item)]);
  };
  await fixture(id,email,{payment_status:'unpaid'});await fixture(abandoned,email,{payment_status:'unpaid',status:'expired'});
  await fixture(mismatch,'different@example.test');await fixture(collect,email);await fixture(existing,'known@example.test');
  await Promise.all([acceptAcpPayments(),acceptAcpPayments()]);
  assert.equal(status(await row(id)),'pending_payment');assert.equal(status(await row(abandoned)),'expired');
  assert.equal(status(await row(mismatch)),'needs_review');assert.equal((await row(mismatch)).guest_id,null);
  assert.equal((await row(collect)).state,'paid');assert.equal((await row(existing)).user_id,null);
  await sql(`update stripe.checkout_sessions set _raw_data=_raw_data||'{"payment_status":"paid"}' where id=$1`,['cs_'+id]);
  await Promise.all([acceptAcpPayments(),acceptAcpPayments()]);await recordRewards();
  assert.equal((await row(id)).guest_id,(await row(collect)).guest_id);
  assert.equal(await start(email,attempt),null);
  const reward=async(key:string)=>(await sql('select * from dot_rewards where order_key=$1',['acp:'+key])).rows;
  for(const key of [existing,id,collect]){assert.equal((await reward(key))[0].user_id,null);assert.equal((await row(key)).email,null)}
  console.log('Guest checkout, alias, existing address, collection, retries, expiry, delayed and duplicate payment, mismatch passed');
  let calls=0,unavailable=true;
  const issued:any[]=[];
  const issue=async(key:string)=>{
    let alias='';
    return issueAcpLine(key,{
      brand:async()=>'brand',baseUrl:()=>'fixture',
      findByEmail:async()=>key===existing?{endUserId:'someone-else'}:null,
      provision:async({email:used}:any)=>{alias=used;return {endUserId:'eu'+key,recovered:false}},
      get:async(who:string)=>who==='someone-else'?{email:'known@example.test',brandId:'other',endUserId:who}:{email:alias,brandId:'brand',endUserId:who},
      line:async(input:any)=>{calls++;issued.push(input);return {ok:true,body:{lineId:await sandboxLine(key)}}},
      guestLine:async(input:any)=>{calls++;assert.equal(key,existing,'only when the email has a carrier conflict');assert.match(alias,/@guest\.dotmobile\.app$/);assert.deepEqual(input,{endUserId:'eu'+key,countryCode:'CA'});throw Error('ambiguous')},
    } as any,async()=>{if(key===collect&&unavailable)throw Error();return false});
  };
  await sql(`update users set oxio_end_user_id=null where email='known@example.test'`);
  await Promise.all([issueAcpPaid(issue),issueAcpPaid(issue)]);await issueAcpPaid(issue);
  assert.equal(calls,2);assert.equal((await row(existing)).state,'review');assert.equal((await row(collect)).guest_retries,1);
  unavailable=false;await sql('update dot_acp_orders set retry_after=now()');await issueAcpPaid(issue);await issueAcpPaid(issue);
  assert.equal(calls,3);assert.equal((await row(id)).state,'issued');
  // The email from Stripe is enough: one account, its lines and its rewards, with nothing to claim.
  const owner=(await sql('select id,oxio_end_user_id from users where email=$1',[email])).rows;
  assert.equal(owner.length,1);assert.equal(owner[0].oxio_end_user_id,'eu'+id);
  assert.deepEqual(issued.map(i=>[i.userId,i.force]),[[owner[0].id,false],[owner[0].id,true]],'both eSIMs are on the same account');
  await recordRewards();await createWallets();
  for(const key of [id,collect]){assert.equal((await row(key)).user_id,owner[0].id);assert.deepEqual((await reward(key)).map(r=>r.user_id),[owner[0].id])}
  assert.equal((await sql('select 1 from dot_wallets where user_id=$1',[owner[0].id])).rowCount,1);
  const known=(await sql(`select id from users where email='known@example.test'`)).rows;assert.equal(known.length,1);
  assert.equal((await reward(existing))[0].user_id,known[0].id);assert.equal((await reward(mismatch))[0].user_id,null);
  assert.equal((await sql('select 1 from auth_signin_cohort where user_id=$1 and email_lower=$2',[owner[0].id,email])).rowCount,1,'they can sign in later with that email');
  const mail:any[]=[];
  await sendAccessEmails(async m=>{mail.push(m);throw Error()},undefined,paid);
  await sql('update dot_acp_orders set email_attempt_at=null');await sendAccessEmails(async m=>{mail.push(m)},undefined,paid);
  const pair=mail.filter(m=>m.guestOrder===id);assert.equal(pair.length,2);assert.deepEqual(pair[0],pair[1]);assert.equal(pair[0].email,email);
  const token=pair[0].link.split('#')[1];assert.ok(!JSON.stringify(await row(id)).includes(token));
  const realFetch=globalThis.fetch;let message:any;
  globalThis.fetch=async(_,opts)=>{message=JSON.parse(String(opts?.body));return new Response('{}')};
  try{await sendAccessEmail({...pair[0],email:'check@resend.dev'})}finally{globalThis.fetch=realFetch}
  for(const body of [message.text,message.html])for(const word of [id,'Payment confirmed','iOS','Android','No data plan','support@dotmobile.app','/signup?next=/me/billing'])assert.ok(body.includes(word),word);
  assert.doesNotMatch(message.text+message.html,/claim/i);
  let clicks=0;
  runInNewContext(readFileSync('client/public/static/esim-access.js','utf8'),{location:{hash:'#'+token},document:{getElementById:()=>({addEventListener:()=>clicks++})},fetch:()=>assert.fail()});
  assert.equal(clicks,2);assert.equal((await row(id)).access_used_at,null);
  console.log('Isolated profile, safe retry, ambiguous review, email contents and retry, scanner visit passed');
  const me={subject:'user_guest',email,firstName:null,lastName:null};
  assert.throws(()=>verifiedEmailProfile(me.subject,{emailAddresses:[{emailAddress:email,verification:{strategy:'email_code',status:'unverified'}}]}));
  for(const other of ['other@example.test','new@example.test']){assert.equal(await orderStatus({...me,email:other},id,paid),null);assert.equal(await resendEmail({...me,email:other},id),null)}
  assert.equal((await orderStatus(me,id,paid))?.status,'access_email_sent');
  assert.equal(await resendAccess(id),'recent');await sql(`update dot_acp_orders set emailed_at=now()-interval '3 minutes' where id=$1`,[id]);
  assert.equal(await resendAccess(id),'queued');assert.equal(await redeem(token,paid),null);
  await sendAccessEmails(async m=>{mail.push(m)},undefined,paid);
  const fresh=mail.at(-1).link.split('#')[1];assert.equal(await redeem(fresh,async()=>true),null);assert.equal(status(await row(id)),'refunded');
  console.log('Automatic accounts and wallets, account isolation, one reward per order, resend and refund passed');
  for(const signed of [null,me]){
    const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
    const tools=toolServer(signed,undefined,async()=>{},async order=>{
      if(signed){assert.equal(order.email,email);assert.equal(order.mcp_subject,me.subject)}
      else assert.equal(order.confirmed_email,email);
      return 'https://checkout.example.test/'+order.id;
    });
    await tools.connect(serverTransport);
    const client=new Client({name:'fixture',version:'1'});await client.connect(clientTransport);
    const offer=await client.callTool({name:'get_products',arguments:{}});
    assert.equal((offer.structuredContent as any).products[0].amount,100);
    const buy=(delivery:string)=>client.callTool({name:'create_checkout',arguments:{email:delivery,product_id:'esim_beta',attempt_id:(offer.structuredContent as any).attempt_id}});
    if(signed)assert.ok((await buy('somebody@example.test')).isError);
    const checkout=await buy(email);
    assert.equal((checkout.structuredContent as any)?.status,signed?'awaiting_payment':'pending_payment');
    assert.deepEqual((await buy(email)).structuredContent,checkout.structuredContent);
    await client.close();await tools.close();
  }
  console.log('Anonymous and signed-in tool calls, confirmed primary address and retries passed');
  await protocol();
}

async function protocol(){
  const app=express();esimMcp(app);process.env.STRIPE_ACP_WEBHOOK_SECRET='fixture';
  acpCheckout(app,async()=>new Stripe('fixture'));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+(server.address() as any).port;
  try{
    const rpc=(method:string,params={},headers={})=>fetch(base+'/mcp/esim',{method:'POST',headers:{accept:'application/json, text/event-stream','content-type':'application/json',...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    const result=async(method:string,params={})=>{const response=await rpc(method,params);assert.equal(response.status,200);return JSON.parse((await response.text()).split('data: ')[1]).result};
    assert.equal((await rpc('tools/list',{},{authorization:'Basic invalid'})).status,401);
    assert.equal((await result('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}})).serverInfo.name,'dot-esim');
    const {tools}=await result('tools/list');assert.equal(tools.length,4);
    for(const tool of tools){assert.deepEqual(tool.securitySchemes,tool._meta.securitySchemes);assert.equal(tool.securitySchemes.length,['get_products','create_checkout'].includes(tool.name)?2:1)}
    if(process.env.WRITE_TOOL_SCHEMA)writeFileSync('docs/esim-tools.json',JSON.stringify(tools,null,2)+'\n');
    else assert.deepEqual(tools,JSON.parse(readFileSync('docs/esim-tools.json','utf8')));
    for(const name of ['get_order_status','resend_access_email']){
      const reply=await result('tools/call',{name,arguments:name==='get_order_status'?{}:{order_id:'acp_cs_'+'1'.repeat(24),confirm:true}});
      assert.ok(reply.isError&&reply._meta['mcp/www_authenticate']);
    }
    assert.ok((await result('tools/call',{name:'resend_access_email',arguments:{order_id:'acp_cs_'+'1'.repeat(24)}})).isError);
    const rejected=await fetch(base+'/stripe/webhook-acp/chatgpt_esim_a1b2c3d4e5f6',{method:'POST',headers:{'content-type':'application/json','stripe-signature':'invalid'},body:'{}'});
    assert.equal(rejected.status,400);
    console.log('MCP initialization, mixed discovery, invalid credentials, OAuth challenges, resend confirmation and invalid Stripe signature passed');
  }finally{server.close()}
}
