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
  const mismatch=(await start())!.order_id;
  const fixture=async(key:string,delivery:string,overrides={})=>{
    const session='cs_'+key;
    const data={...sessions.get(session),customer_details:{email:delivery},payment_status:'paid',status:'complete',payment_intent:'pi_'+key,...overrides};
    for(const [table,item] of [['checkout_sessions',data],['checkout_session_line_items',{id:'li_'+key,checkout_session:session,price:'testprice',quantity:1,amount_total:100,currency:'usd'}]])
      await sql(`insert into stripe.${table} (_account_id,_raw_data,_updated_at) values ('test',$1,now())`,[JSON.stringify(item)]);
  };
  await fixture(id,'payer@example.test',{payment_status:'unpaid',customer_email:'billing@example.test'});await fixture(abandoned,email,{payment_status:'unpaid',status:'expired'});
  await fixture(mismatch,'invalid',{customer_email:'billing@example.test'});await fixture(collect,email,{customer_email:"other@example.test"});await fixture(existing,'known@example.test');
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
  for(const body of [message.text,message.html])for(const word of [id,'Payment confirmed','iPhone','Android','No data plan','support@dotmobile.app','/login?esim=1#email=check%40resend.dev'])assert.ok(body.includes(word),word);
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
      else assert.ok(order.confirmed_email===email||order.confirmed_email===null);
      return 'https://checkout.example.test/'+order.id;
    });
    await tools.connect(serverTransport);
    const client=new Client({name:'fixture',version:'1'});await client.connect(clientTransport);
    const guide=client.getInstructions()!;
    assert.match(guide,/unclear, ask where to start before using tools/);
    assert.match(guide,/Existing eSIM: no new checkout/);
    assert.match(guide,/Already has data or settings only: skip both purchases/);
    assert.match(guide,/US\$1.00 once.*no data or subscription.*US\$20.*10 GB GLOBAL PAYG data only/);
    assert.match(guide,/New eSIM only: call get_products.*Explicitly confirm.*create_checkout.*attempt_id.*Stripe/);
    assert.match(guide,/confirmed payment.*private delivery email.*Wi-Fi.*enable Dot/);
    assert.match(guide,/Registration alone does not mean mobile internet works/);
    assert.ok(guide.includes('https://gorse.dotmobile.app/checkout?plan=global-payg'));
    assert.match(guide,/Never call get_products or create_checkout for data or settings.*eligible line.*replace remaining data.*separate payment/);
    assert.match(guide,/iPhone: .*Roaming.*internet\.oxio\.com.*Android: .*save it and select it/);
    assert.match(guide,/data is active.*turn off Wi-Fi.*webpage.*restart.*support/);
    const before=(await sql('select count(*) from dot_acp_orders')).rows[0].count;
    assert.ok((await client.callTool({name:'create_checkout',arguments:{product_id:'global-payg'}})).isError);
    assert.equal((await sql('select count(*) from dot_acp_orders')).rows[0].count,before);
    const offer=await client.callTool({name:'get_products',arguments:{}});
    assert.equal((offer.structuredContent as any).products[0].amount,100);
    const buy=(delivery?:string)=>client.callTool({name:'create_checkout',arguments:{email:delivery,product_id:'esim_beta',attempt_id:(offer.structuredContent as any).attempt_id}});
    for(const bad of ['','   ','broken'])assert.ok((await buy(bad)).isError);
    if(!signed){
      const omitted=await client.callTool({name:'create_checkout',arguments:{product_id:'esim_beta',attempt_id:randomUUID()}});
      assert.equal((await row((omitted.structuredContent as any).order_id)).confirmed_email,null);
    }
    const checkout=await buy(email);
    assert.equal((checkout.structuredContent as any)?.status,signed?'awaiting_payment':'pending_payment');
    assert.deepEqual((await buy(email)).structuredContent,checkout.structuredContent);
    assert.ok((await buy('somebody@example.test')).isError);
    if(signed){
      assert.deepEqual((await buy()).structuredContent,checkout.structuredContent);
      // A late retry of the same attempt, after that order was finished, never opens a second payment.
      const first=(checkout.structuredContent as any).order_id;
      await sql(`update dot_acp_orders set state='issued',paid_at=now() where id=$1`,[first]);
      const late=(await buy(email)).structuredContent as any;
      assert.equal(late.order_id,first);assert.equal(late.checkout_url,null);
      assert.equal((await sql('select 1 from dot_acp_orders where mcp_subject=$1',[me.subject])).rowCount,1);
      await sql('delete from dot_acp_orders where id=$1',[first]);
    }
    await client.close();await tools.close();
  }
  await support(me,collect,mail);
  const recipient='known+travel@example.test';
  const buyer={...me,firstName:'Buyer',lastName:'Only'};
  const [a,b]=InMemoryTransport.createLinkedPair();
  const tools=toolServer(buyer,undefined,async()=>{},order=>paymentPage(order,async()=>stripe));
  await tools.connect(b);
  const client=new Client({name:'signed',version:'1'});await client.connect(a);
  const key=randomUUID();
  const buy=(email?:string)=>client.callTool({name:'create_checkout',arguments:{product_id:'esim_beta',attempt_id:key,email}});
  const gift=(await buy(recipient)).structuredContent as any;
  assert.equal(gift.status,'pending_payment');
  const order=gift.order_id,stored=await row(order),session=sessions.get('cs_'+order);
  assert.equal(stored.confirmed_email,recipient);assert.equal(session.customer_email,recipient);
  for(const field of ['mcp_subject','email','first_name','last_name','user_id'])assert.equal(stored[field],null);
  assert.deepEqual((await buy(recipient)).structuredContent,gift);
  for(const changed of [undefined,email,'other@example.test'])assert.ok((await buy(changed)).isError);
  session.customer_email=email;assert.ok((await buy(recipient)).isError,'stale Stripe page');
  await fixture(order,email);
  await Promise.all([acceptAcpPayments(),acceptAcpPayments()]);
  const before=calls;await issueAcpPaid(issue);await acceptAcpPayments();await issueAcpPaid(issue);
  assert.equal(calls,before+1);assert.equal((await row(order)).state,'issued');
  const target=(await sql('select * from users where email=$1',[recipient])).rows[0];
  assert.equal(target.first_name,null);assert.equal(target.last_name,null);
  assert.equal((await row(order)).user_id,target.id);assert.equal(issued.at(-1).userId,target.id);
  assert.deepEqual((await reward(order)).map(r=>r.user_id),[target.id]);
  assert.equal((await sql('select email from users where id=$1',[owner[0].id])).rows[0].email,email);
  const deliver=()=>sendAccessEmails(async m=>{mail.push(m)},undefined,paid);
  await deliver();assert.equal(mail.at(-1).email,recipient);assert.equal(mail.at(-1).guestOrder,order);
  assert.equal(await orderStatus(buyer,order,paid),null);assert.equal(await resendEmail(buyer,order,paid,deliver),null);
  const verified={...me,subject:'user_recipient',email:recipient};
  assert.equal((await orderStatus(verified,order,paid))?.status,'access_email_sent');
  await sql(`update dot_acp_orders set emailed_at=now()-interval '3 minutes' where id=$1`,[order]);
  assert.ok((await resendEmail(verified,order,paid,deliver))?.sent);assert.equal(mail.at(-1).email,recipient);
  assert.ok((await buy(recipient)).isError);assert.ok((await buy()).isError);
  await client.close();await tools.close();
  console.log('Anonymous and signed-in tool calls, confirmed primary address and retries passed');
  await protocol();
}

// Both configurations of the two support tools, signed in, with a test mailbox.
async function support(me:any,order:string,mail:any[]){
  const paid=async()=>false,banned=/checkout|price|amount|currency|usd|US\$|\bdotm\b|reward|stripe|https?:|buy|purchase|withheld|@example/i;
  const connect=async(customer:any,support:boolean)=>{
    const [a,b]=InMemoryTransport.createLinkedPair();
    const tools=toolServer(customer,undefined,async()=>{},undefined,{support,reversed:paid,send:()=>sendAccessEmails(async m=>{mail.push(m)},undefined,paid)});
    await tools.connect(b);const client=new Client({name:'fixture',version:'1'});await client.connect(a);return client;
  };
  const call=async(client:Client,name:string,args={})=>client.callTool({name,arguments:args});
  const set=(state:string)=>pool.query(`update dot_acp_orders set ${state} where id=$1`,[order]);
  const missing='acp_cs_'+'2'.repeat(24);
  await set('created_at=now()');
  for(const mode of [false,true]){
    const client=await connect(me,mode),stranger=await connect({...me,subject:'user_none',email:'new@example.test'},mode);
    const website=await connect({...me,subject:'user_known',email:'website-only@example.test'},mode);
    const latest=(await call(client,'get_order_status')).structuredContent as any;
    assert.equal(latest.order_found,true);assert.equal(latest.order_id,order,'newest order');
    for(const reply of [await call(stranger,'get_order_status'),await call(website,'get_order_status'),await call(stranger,'get_order_status',{order_id:order}),await call(client,'get_order_status',{order_id:missing})]){
      assert.ok(!reply.isError);assert.deepEqual(Object.keys(reply.structuredContent as any).sort(),['message','order_found']);assert.equal((reply.structuredContent as any).order_found,false);
    }
    assert.ok((await call(client,'get_order_status',{order_id:'bad'})).isError,'a malformed reference is still an error');
    for(const args of [{order_id:order},{order_id:order,confirm:false},{order_id:order,confirm:true,email:'new@example.test'}])assert.ok((await call(client,'resend_access_email',args)).isError);
    const denied=(await call(stranger,'resend_access_email',{order_id:order,confirm:true})).structuredContent as any;assert.equal(denied.sent,false);
    // Confirmed resend: the old link stops working and the new one goes only to the original address.
    const old=mail.filter(m=>m.guestOrder===order).at(-1).link.split('#')[1],before=mail.length;
    await set(`emailed_at=now()-interval '3 minutes'`);
    const sent=await call(client,'resend_access_email',{order_id:order,confirm:true});
    assert.equal((sent.structuredContent as any).sent,true);assert.equal(mail.length,before+1);assert.equal(mail.at(-1).email,me.email);
    const fresh=mail.at(-1).link.split('#')[1];assert.notEqual(fresh,old);assert.ok(!JSON.stringify(sent).includes(fresh));assert.equal(await redeem(old,paid),null);
    // The link lasts 24 hours, then stops. The clock is moved by shifting the stored expiry.
    const left=mail.at(-1).expiresAt.getTime()-Date.now();assert.ok(left>86390000&&left<=86401000);
    await set(`access_expires_at=access_expires_at-interval '24 hours 1 second'`);assert.equal(await redeem(fresh,paid),null);
    await set(`access_expires_at=now()+interval '1 minute'`);assert.ok(await redeem(fresh,paid));assert.equal(await redeem(fresh,paid),null,'one use');
    if(!mode)continue;
    const listed=await client.listTools();
    assert.deepEqual(listed.tools.map(t=>t.name).sort(),['get_order_status','resend_access_email']);
    const seen=[JSON.stringify(listed.tools).replaceAll('http://json-schema.org/draft-07/schema#',''),client.getInstructions()];
    for(const name of ['get_products','create_checkout'])assert.ok((await call(client,name,{product_id:'esim_beta'})).isError);
    for(const [state,want] of [[`state='open',session_id=null`,'pending_payment'],[`state='canceled',session_id='cs_'||id`,'expired'],[`state='paid'`,'paid'],[`state='activating',emailed_at=null`,'provisioning'],[`state='review'`,'needs_review'],[`state='issued',emailed_at=now()`,'access_email_sent']]){
      await set(state);const reply=await call(client,'get_order_status',{order_id:order});
      assert.equal((reply.structuredContent as any).status,want);seen.push(JSON.stringify(reply));
      if(want!=='access_email_sent')seen.push(JSON.stringify(await call(client,'resend_access_email',{order_id:order,confirm:true})));
      assert.deepEqual(Object.keys(reply.structuredContent as any).sort(),['access_email_sent_at','access_link_expires_at','message','order_found','order_id','status']);
    }
    seen.push(JSON.stringify(sent),JSON.stringify(await call(stranger,'get_order_status')));
    for(const item of seen)assert.doesNotMatch(item!,banned);
  }
  console.log('Empty results, newest order, resend confirmation, 24-hour single-use link and support-only configuration passed');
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
    // The support-only address does not exist unless it is switched on, and then always requires sign-in.
    assert.equal((await fetch(base+'/mcp/esim-support',{method:'POST'})).status,404);
    const extra=express();process.env.DOT_ESIM_SUPPORT_MCP='enabled';esimMcp(extra);delete process.env.DOT_ESIM_SUPPORT_MCP;
    const second=extra.listen(0,'127.0.0.1');await new Promise(resolve=>second.once('listening',resolve));
    try{
      const at='http://127.0.0.1:'+(second.address() as any).port,send=(path:string)=>fetch(at+path,{method:'POST',headers:{accept:'application/json, text/event-stream','content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});
      const closed=await send('/mcp/esim-support');assert.equal(closed.status,401);assert.match(closed.headers.get('www-authenticate')!,/oauth-protected-resource\/mcp\/esim-support"/);
      assert.match((await (await fetch(at+'/.well-known/oauth-protected-resource/mcp/esim-support')).json()).resource,/\/mcp\/esim-support$/);
      const usual=JSON.parse((await (await send('/mcp/esim')).text()).split('data: ')[1]).result.tools;assert.deepEqual(usual,tools,'the private configuration is unchanged');
    }finally{second.close()}
    const rejected=await fetch(base+'/stripe/webhook-acp/chatgpt_esim_a1b2c3d4e5f6',{method:'POST',headers:{'content-type':'application/json','stripe-signature':'invalid'},body:'{}'});
    assert.equal(rejected.status,400);
    console.log('MCP initialization, mixed discovery, invalid credentials, OAuth challenges, resend confirmation and invalid Stripe signature passed');
  }finally{server.close()}
}
