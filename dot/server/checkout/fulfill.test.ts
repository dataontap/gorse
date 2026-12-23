// Run only through test-checkout.sh in a disposable socket-only database.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

test('fulfillment requires matching confirmed payment and never submits twice',{skip:!process.env.DOT_ISOLATED_CHECKOUT_TEST},async()=>{
  const {sessionPool:pool}=await import('@shared/db');
  const {acceptPayments,issuePaid,issueLine,findIdentity,acceptAcpPayments,issueAcpPaid,issueAcpLine,pollOpenOrders,NotStarted}=await import('./fulfill');
  const {currentPrice}=await import('./stripe');
  const url=new URL(process.env.DOT_DATABASE_URL!);
  assert.match(url.searchParams.get('host')||'',/^\/tmp\/dot-checkout-test\./);
  const user=randomUUID(), order=randomUUID();
  const sql=(q:string,params:unknown[]=[])=>pool.query(q,params);
  const state=async()=> (await sql('select state from dot_esim_orders')).rows[0].state;
  try{
    await sql(`insert into users(id) values($1)`,[user]);
    const fixture=(table:string,record:object)=>sql(`insert into stripe.${table} (_account_id,_raw_data,_updated_at) values ('test',$1,now())`,[JSON.stringify(record)]);
    await sql(`insert into stripe.accounts(_raw_data,_updated_at) values ('{"id":"test"}',now())`);
    await fixture('products',{id:'esim_beta',active:true,livemode:false});
    await fixture('prices',{id:'testprice',product:'esim_beta',active:true,livemode:false,unit_amount:100,currency:'usd',type:'one_time'});
    assert.equal(await currentPrice(),'testprice');
    await sql(`insert into dot_esim_orders(id,user_id,session_id,price_id,live) values ($1,$2,'cs_test','testprice',false)`,[order,user]);
    const session={id:'cs_test',livemode:false,mode:'payment',client_reference_id:order,metadata:{order_id:order,sku:'esim_beta'},currency:'usd',amount_total:100,amount_subtotal:100,status:'complete',payment_status:'unpaid',payment_intent:'pi_test'};
    await fixture('checkout_sessions',session);
    await fixture('checkout_session_line_items',{id:'testitem',checkout_session:'cs_test',price:'testprice',quantity:1,amount_total:100,currency:'usd'});
    await acceptPayments();assert.equal(await state(),'open');
    session.payment_status='paid';
    for(const [column,invalid] of [['currency','cad'],['amount_total',99],['client_reference_id','other'],['livemode',true],['status','expired']] as const){
      await sql(`update stripe.checkout_sessions set _raw_data=$1`,[JSON.stringify({...session,[column]:invalid})]);
      await acceptPayments();assert.equal(await state(),'open',column);
    }
    await sql(`update stripe.checkout_sessions set _raw_data=$1`,[JSON.stringify(session)]);
    await sql(`update stripe.checkout_session_line_items set _raw_data=_raw_data||'{"price":"wrong"}'`);
    await acceptPayments();assert.equal(await state(),'open');
    await sql(`update stripe.checkout_session_line_items set _raw_data=_raw_data||'{"price":"testprice"}'`);
    await Promise.all([acceptPayments(),acceptPayments()]);assert.equal(await state(),'paid');
    let calls=0;const fake=async(id:string)=>{assert.equal(id,user);calls++;return 'testline'};
    await Promise.all([issuePaid(fake),issuePaid(fake)]);await acceptPayments();await issuePaid(fake);
    assert.equal(calls,1);assert.equal(await state(),'issued');
    await sql(`update dot_esim_orders set state='paid',line_id=null`);
    await issuePaid(async()=>{throw new NotStarted()});assert.equal(await state(),'paid','a failed lookup is retried automatically');
    await issuePaid(async()=>{throw Error('timeout')});await acceptPayments();await issuePaid(fake);
    assert.equal(calls,1);assert.equal(await state(),'review');

    // Emails the carrier already knows are linked and served, not held for review.
    await sql(`alter table users add created_at timestamp default now(),add email text,add first_name text,add last_name text,add enabled boolean default true,add role text default 'user',
      add oxio_end_user_id text,add oxio_line_id text,add oxio_sync_status text,add oxio_last_sync_env text,add oxio_last_sync_at timestamptz`);
    await sql(`create table auth_identities(user_id varchar,verified_email text,revoked_at timestamptz,id serial,issuer text,provider text,subject text,linked_via text,linked_by_user_id varchar,unique(issuer,subject))`);
    await sql(`update users set email='known@example.test',enabled=true,role='user'`);
    await sql(`insert into auth_identities values($1,'known@example.test')`,[user]);
    const customer={endUserId:'eu1',brandId:'dot',email:'Known@example.test'};
    const lines:any[]=[];let created=0;
    const api:any={findByEmail:async()=>customer,get:async()=>customer,brand:async()=>'dot',baseUrl:()=>'test',
      provision:async()=>{created++;return {endUserId:'eu1',recovered:false}},line:async(p:any)=>{lines.push(p);return {ok:true,status:201,body:{lineId:'line'+lines.length}}}};
    const unbind=()=>sql('update users set oxio_end_user_id=null where id=$1',[user]);
    await sql(`update dot_esim_orders set state='paid',line_id=null`);
    await issuePaid(id=>issueLine(id,api));
    assert.equal(await state(),'issued');assert.equal(created,0);assert.equal(lines.length,1);
    assert.equal(lines[0].expectedEndUserId,'eu1');assert.equal(lines[0].force,true,'a returning customer may already have a line');
    await unbind();
    // The first lookup misses the customer, but creating them reports they exist.
    let lookups=0;
    await issueLine(user,{...api,findByEmail:async()=>lookups++?customer:null,provision:async()=>({endUserId:'eu1',recovered:true})});
    assert.equal(lines[1].force,true);await unbind();
    await issueLine(user,{...api,findByEmail:async()=>null});
    assert.equal(created,1);assert.equal(lines[2].force,false,'a new customer gets exactly one line');await unbind();
    await sql(`update users set role='owner' where id=$1`,[user]);
    await issueLine(user,api);assert.equal((await sql('select role from users where id=$1',[user])).rows[0].role,'owner','the Owner can buy and stays Owner');
    lines.pop();await unbind();
    await sql(`update users set role='agent' where id=$1`,[user]);await assert.rejects(issueLine(user,api));
    await sql(`update users set role='user' where id=$1`,[user]);
    await assert.rejects(issueLine(user,{...api,get:async()=>{throw Error('down')}}),NotStarted);
    const status=async(override={})=>(await findIdentity(user,'known@example.test',{...api,...override})).status;
    assert.equal(await status(),'known');
    assert.equal(await status({get:async()=>({...customer,brandId:'other'})}),'conflict');
    assert.equal(await status({get:async()=>({...customer,email:'someone@example.test'})}),'conflict');
    await sql(`insert into users(id,oxio_end_user_id) values('other','eu1')`);
    assert.equal(await status(),'conflict','another account keeps its own mobile identity');
    assert.equal(lines.length,3);

    // ChatGPT: a paid order creates a claimable account, one line and one email.
    const {sendAccessEmails,sendAccessEmail,redeem,resendAccess}=await import('./access');const paidStill=async()=>false;
    await sql('alter table users alter id set default gen_random_uuid()::text');
    await sql('create table auth_signin_cohort(issuer text,user_id varchar,email_lower text,enrolled_by text not null)');
    await sql('create table oxio_lines(line_id text,iccid text,activation_url text,activation_code text)');
    await sql(`insert into dot_acp_orders(id,item_id,order_id,session_id,price_id,live,email,first_name) values('acp_cs_1','li_1','acp_ord_1','cs_acp','testprice',false,'buyer@example.test','Bo')`);
    const acp=async()=>(await sql('select * from dot_acp_orders')).rows[0];
    const paid={...session,id:'cs_acp',client_reference_id:'acp_cs_1',metadata:{acp_session_id:'acp_cs_1',source:'app'}};
    await fixture('checkout_sessions',paid);
    await fixture('checkout_session_line_items',{id:'acpitem',checkout_session:'cs_acp',price:'testprice',quantity:1,amount_total:100,currency:'usd'});
    const polled:string[]=[];const poll=()=>pollOpenOrders(async id=>{polled.push(id)});
    await poll();assert.equal(polled.length,0);
    await sql(`update dot_acp_orders set updated_at=now()-interval '2 minutes'`);await poll();await poll();assert.deepEqual(polled,['cs_acp']);
    await acceptAcpPayments();assert.equal((await acp()).state,'open','only ChatGPT sessions count');
    await sql(`update stripe.checkout_sessions set _raw_data=$1 where id='cs_acp'`,[JSON.stringify({...paid,metadata:{acp_session_id:'acp_cs_1',source:'acp_chatgpt'}})]);
    await Promise.all([acceptAcpPayments(),acceptAcpPayments()]);assert.equal((await acp()).state,'paid');
    const buyerApi={...api,findByEmail:async()=>null,get:async()=>({endUserId:'eu9',brandId:'dot'}),provision:async()=>({endUserId:'eu9',recovered:false})};
    const before=lines.length;const issue=(id:string)=>issueAcpLine(id,buyerApi,paidStill);
    await Promise.all([issueAcpPaid(issue),issueAcpPaid(issue)]);
    let bought=await acp();assert.equal(bought.state,'issued');assert.equal(lines.length,before+1);assert.equal(lines[before].force,false);
    const claim=(await sql('select * from auth_signin_cohort')).rows;
    assert.deepEqual([claim.length,claim[0].user_id,claim[0].email_lower],[1,bought.user_id,'buyer@example.test']);
    // The customer gets a private link by email. The code itself is never in the email or the order.
    await sql('update dot_esim_orders set emailed_at=now()');
    const mail:any[]=[];const send=async(m:any)=>{mail.push(m)};let refreshed=0;const due=()=>sql('update dot_acp_orders set email_attempt_at=null');
    await sendAccessEmails(send,async()=>{refreshed++},paidStill);
    assert.equal(mail.length,0,'waits for the activation code');assert.equal(refreshed,1);
    await sql(`insert into oxio_lines values($1,'8900','LPA:1$test$code',null)`,[bought.line_id]);
    await due();await sendAccessEmails(async m=>{mail.push(m);throw Error('mail down')},undefined,paidStill);
    await due();await Promise.all([sendAccessEmails(send,undefined,paidStill),sendAccessEmails(send,undefined,paidStill)]);await sendAccessEmails(send,undefined,paidStill);
    assert.equal(mail.length,2);assert.deepEqual([mail[0].key,mail[0].link],[mail[1].key,mail[1].link],'a retry is the same email, so the provider sends it once');
    assert.equal(mail[1].email,'buyer@example.test');
    const token=mail[1].link.split('#')[1];bought=await acp();
    assert.ok(!JSON.stringify([bought,mail]).includes('LPA:'));assert.ok(!JSON.stringify(bought).includes(token),'only the hash is stored');
    assert.equal(await redeem('x'.repeat(43),paidStill),null);
    await assert.rejects(redeem(token,async()=>{throw Error('Stripe down')}));assert.equal((await acp()).access_used_at,null,'a failed check does not use up the link');
    const opened=await Promise.all([redeem(token,paidStill),redeem(token,paidStill)]);
    assert.deepEqual(opened.map(o=>o?.code).filter(Boolean),['LPA:1$test$code'],'opens exactly once');
    // A resend replaces the link.
    assert.equal(await resendAccess('acp_cs_1'),'recent');
    await sql(`update dot_acp_orders set emailed_at=now()-interval '5 minutes'`);assert.equal(await resendAccess('acp_cs_1'),'queued');
    await sendAccessEmails(send,undefined,paidStill);assert.equal(mail.length,3);const renewed=mail[2].link.split('#')[1];
    assert.notEqual(renewed,token);assert.equal(await redeem(token,paidStill),null);
    await sql(`update dot_acp_orders set access_expires_at=now()-interval '1 second'`);assert.equal(await redeem(renewed,paidStill),null,'expired');
    await sql(`update dot_acp_orders set access_expires_at=now()+interval '1 day'`);
    assert.equal(await redeem(renewed,async()=>true),null,'refunded');assert.equal(await redeem(renewed,paidStill),null);assert.equal(await resendAccess('acp_cs_1'),'unavailable');
    // The email explains the phone settings and that no data is included.
    const realFetch=globalThis.fetch;let sentMail:any;
    process.env.DOT_ESIM_EMAIL_KEY='test';process.env.DOT_ESIM_EMAIL_FROM='dot@example.test';process.env.REPLIT_DEV_DOMAIN||='preview.example.test';
    globalThis.fetch=(async(_url:any,init:any)=>{sentMail=JSON.parse(init.body);return new Response('{}')}) as any;
    try{await sendAccessEmail({key:'k',email:'check@resend.dev',link:'https://example.test/esim/access#t',expiresAt:new Date(),test:false})}finally{globalThis.fetch=realFetch}
    for(const body of [sentMail.text,sentMail.html]){assert.match(body,/internet\.oxio\.com/);assert.match(body,/data roaming/i);assert.match(body,/No data plan is included/)}
    // A payment refunded before activation never reaches the carrier.
    await sql(`update dot_acp_orders set state='paid',line_id=null,revoked_at=null`);const untouched=lines.length;
    await issueAcpPaid(order=>issueAcpLine(order,buyerApi,async()=>true));
    assert.equal((await acp()).state,'canceled');assert.equal(lines.length,untouched);
    await issueAcpPaid(order=>issueAcpLine(order,buyerApi,paidStill));assert.equal(lines.length,untouched);
    await sql(`update dot_acp_orders set revoked_at=null`);
    // Website buyers get the same email; orders from before it existed do not.
    await sql(`update dot_esim_orders set state='issued',live=false,line_id=$1,paid_at=now(),session_id=coalesce(session_id,'cs_web'),emailed_at=now()`,[bought.line_id]);
    await sendAccessEmails(send,undefined,paidStill);assert.equal(mail.length,3);
    await sql('update dot_esim_orders set emailed_at=null');await sendAccessEmails(send,undefined,paidStill);assert.equal(mail.length,4);
    assert.equal((await redeem(mail[3].link.split('#')[1],paidStill))?.code,'LPA:1$test$code');
    // ChatGPT customers see only their own orders.
    const {orderStatus,resendEmail}=await import('./mcp');const me={subject:'user_a',email:'buyer@example.test',firstName:null,lastName:null};
    assert.equal(await orderStatus(me,'acp_cs_1'),null);
    await sql(`update dot_acp_orders set mcp_subject='user_a',state='issued'`);
    assert.equal((await orderStatus(me,undefined,paidStill))?.order_id,'acp_cs_1');
    assert.equal((await orderStatus(me,'acp_cs_1',async()=>true))?.status,'refunded');await sql('update dot_acp_orders set revoked_at=null');
    assert.equal(await orderStatus({...me,subject:'user_b'},'acp_cs_1'),null);assert.equal(await resendEmail({...me,subject:'user_b'},'acp_cs_1'),null);
    // A second purchase by the same person adds a line to the same account.
    await sql(`update dot_acp_orders set state='paid',line_id=null`);await issueAcpPaid(issue);
    assert.equal(lines[before+1].force,true);assert.equal((await sql(`select 1 from users where email='buyer@example.test'`)).rowCount,1);

    // GLOBAL PAYG: one payment gives one plan, one order and one payment record.
    const {paygPrice,acceptPaygPayments,deliverPayg}=await import('./payg');
    await fixture('products',{id:'global_data_10gb',name:'GLOBAL PAYG 1 GB',active:true,livemode:false});
    await fixture('prices',{id:'paygprice',product:'global_data_10gb',active:true,livemode:false,unit_amount:2000,currency:'usd',type:'one_time'});
    await assert.rejects(paygPrice(),/10 GB/,'never sold under the wrong amount');
    await sql(`update stripe.products set _raw_data=_raw_data||'{"name":"GLOBAL PAYG 10 GB"}' where id='global_data_10gb'`);
    assert.equal(await paygPrice(),'paygprice');
    await sql(`alter table oxio_lines add id text default gen_random_uuid()::text,add user_id text,add archived_at timestamptz,add subscription_id int`);
    await sql(`create table user_subscriptions(id serial,user_id text,plan_id text,status text,activated_at timestamp default now(),billing_cycle_start timestamp,billing_cycle_end timestamp,expires_at timestamp,auto_renew boolean,metadata jsonb,updated_at timestamp)`);
    await sql(`create table orders(order_number text unique,user_id text,subscription_id int,plan_id text,order_type text,status text,source text,actor_id text,actor_role text,payment_mode text,settlement_status text,previous_state text,new_state text,metadata jsonb,completed_at timestamp,updated_at timestamp)`);
    await sql(`create table payments(user_id text,subscription_id int,amount numeric,currency text,status text,payment_mode text,settlement_status text,payment_method text,transaction_id text,source text,actor_id text,actor_role text,description text,metadata jsonb)`);
    await sql(`create table subscription_events(subscription_id int,user_id text,event_type text,from_state text,to_state text,actor_id text,actor_role text,metadata jsonb)`);
    await sql(`insert into oxio_lines(line_id,user_id) values('payg-line',$1)`,[user]);
    const count=async(table:string)=>Number((await sql(`select count(*) from ${table}`)).rows[0].count);
    const buy=async(n:number,change:object={})=>{
      const {rows:[o]}=await sql(`insert into dot_payg_orders(user_id,line_id,session_id,price_id,live) values($1,'payg-line',$2,'paygprice',false) returning id`,[user,'cs_payg'+n]);
      const record={id:'cs_payg'+n,livemode:false,mode:'payment',client_reference_id:o.id,metadata:{order_id:o.id,sku:'global_payg',...(n===1?{}:{validity_seconds:'315360000'})},currency:'usd',amount_total:2000,amount_subtotal:2000,status:'complete',payment_status:'paid',payment_intent:'pi_'+n};
      await fixture('checkout_sessions',{...record,...change});
      await fixture('checkout_session_line_items',{id:'li_payg'+n,checkout_session:'cs_payg'+n,price:'paygprice',quantity:1,amount_total:2000,currency:'usd'});
      return {id:o.id as string,record,state:async()=>(await sql('select state from dot_payg_orders where id=$1',[o.id])).rows[0].state};
    };
    const first=await buy(1,{amount_total:100});
    await acceptPaygPayments();assert.equal(await first.state(),'open');assert.equal(await count('payments'),0);
    await assert.rejects(buy(9),/dot_payg_orders_one_current/,'one purchase at a time');
    await sql(`update stripe.checkout_sessions set _raw_data=$1 where id='cs_payg1'`,[JSON.stringify(first.record)]);
    await Promise.all([acceptPaygPayments(),acceptPaygPayments()]);
    assert.equal(await first.state(),'paid');
    assert.deepEqual([await count('payments'),await count('orders'),await count('user_subscriptions')],[1,1,1]);
    const paidRow=(await sql('select * from payments')).rows[0];
    assert.deepEqual([paidRow.amount,paidRow.currency,paidRow.transaction_id,paidRow.payment_mode],['20.00','USD','pi_1','test']);
    assert.equal((await sql('select status from orders')).rows[0].status,'pending');
    let sent=0;const attach=(outcome:string,submissionDisposition?:string):any=>async(line:any,_plan:string,hooks:any)=>{
      await hooks.beforeSubmit();await hooks.onBeforeAttach(0);assert.equal(line.lineId,'payg-line');sent++;return {outcome,submissionDisposition,detail:'test'}};
    await deliverPayg(attach('failed','not_submitted_retryable'));assert.equal(await first.state(),'paid','nothing was sent, so it is retried');
    sent=0;await Promise.all([deliverPayg(attach('attached')),deliverPayg(attach('attached'))]);
    assert.equal(sent,1);assert.equal(await first.state(),'issued');
    const bought1=(await sql('select *,expires_at-activated_at as valid from user_subscriptions')).rows[0];
    assert.equal(bought1.status,'active');assert.equal(bought1.valid.days,30);assert.equal(bought1.metadata.topUp,undefined);
    assert.equal((await sql('select status from orders')).rows[0].status,'completed');
    const second=await buy(2);await acceptPaygPayments();await deliverPayg(attach('attached'));
    assert.equal(await second.state(),'issued');assert.equal((await sql(`select metadata->>'topUp' t from user_subscriptions order by id desc limit 1`)).rows[0].t,'true');
    const durations=(await sql(`SELECT extract(epoch FROM expires_at-activated_at)::integer AS lifetime,
      extract(epoch FROM billing_cycle_end-billing_cycle_start)::integer AS cycle,metadata FROM user_subscriptions ORDER BY id`)).rows;
    assert.deepEqual(durations.map(r=>[r.lifetime,r.cycle,r.metadata.validitySeconds]),[[2592000,2592000,2592000],[315360000,2592000,315360000]]);
    const third=await buy(3);await acceptPaygPayments();sent=0;
    await deliverPayg(attach('unknown','uncertain'));await deliverPayg(attach('attached'));
    assert.equal(sent,1,'an uncertain result is never sent again');assert.equal(await third.state(),'review');
    assert.equal(await count('payments'),3);

    // Support sends a payment link. The customer pays the price it promised, once.
    const {activeOffer,createOffer,offerStatus}=await import('./offers');const agent={id:'other',role:'agent'};
    await assert.rejects(createOffer(agent,user,25),/manual check/,'never asks for a second payment');
    await sql(`update dot_payg_orders set state='issued',paid_at=now()-interval '1 minute' where id=$1`,[third.id]);
    for(const bad of [100,51,-10,'25',undefined])await assert.rejects(createOffer(agent,user,bad),/listed discounts/);
    await assert.rejects(createOffer({id:user,role:'agent'},user,50),/own account/);
    await createOffer(agent,user,50);const sentOffer=await createOffer(agent,user,25);
    assert.deepEqual([sentOffer.price,sentOffer.offer?.percent,sentOffer.offer?.cents],['US$15.00',25,1500],'the newest link wins');
    assert.equal(await activeOffer('other'),null,'the price belongs to one account');
    const deal=await buy(4,{amount_total:1500});
    await acceptPaygPayments();assert.equal(await deal.state(),'open','a discount the order does not have is refused');
    await sql(`update dot_payg_orders set amount_cents=1500,offer_id=$2 where id=$1`,[deal.id,sentOffer.offer!.id]);
    await acceptPaygPayments();assert.equal(await deal.state(),'open','the item must cost the same');
    await sql(`update stripe.checkout_session_line_items set _raw_data=_raw_data||'{"amount_total":1500}' where id='li_payg4'`);
    await acceptPaygPayments();assert.equal(await deal.state(),'paid');
    assert.equal(await activeOffer(user),null,'used once');assert.equal((await offerStatus(user)).order?.state,'paid');
    const reduced=(await sql(`select amount,metadata from payments where transaction_id='pi_4'`)).rows[0];
    assert.deepEqual([reduced.amount,reduced.metadata.paymentAmount,reduced.metadata.offerId],['15.00','15.00',sentOffer.offer!.id]);
    await deliverPayg(attach('attached'));assert.equal(await deal.state(),'issued');
    await createOffer(agent,user,10);await sql(`update dot_payg_offers set expires_at=now()-interval '1 second' where percent=10`);
    assert.equal(await activeOffer(user),null,'expired');
    const {recordRewards:record}=await import('./rewards');await record();
    assert.equal((await sql('select amount_cents from dot_rewards where order_key=$1',['payg:'+deal.id])).rows[0].amount_cents,1500,'rewards follow what was paid');
    await sql('delete from dot_rewards');await sql('delete from dot_payg_orders where id=$1',[deal.id]);
    await sql(`update dot_payg_orders set state='review',paid_at=now() where id=$1`,[third.id]);

    // DOTM rewards: each paid order is minted once, to the customer's own wallet.
    const {recordRewards,mintRewards,walletAddress}=await import('./rewards');const {rewardUnits,rewardAmount,DOTM_TOKEN}=await import('@shared/rewards');
    assert.deepEqual([rewardUnits(100),rewardUnits(2000)],[103300000000000000n,2066000000000000000n]);assert.deepEqual([rewardAmount(100),rewardAmount(2000)],['0.1033','2.066']);
    const wallet='0x52908400098527886E0F7030069857D2E4169EE7';
    assert.equal(walletAddress(' '+wallet.toLowerCase()+' '),wallet);
    for(const bad of ['',null,'0x123',wallet.slice(0,-1)+'8','0x'+'0'.repeat(40),DOTM_TOKEN])assert.equal(walletAddress(bad),null,String(bad));
    await sql(`delete from dot_acp_orders`);await sql(`delete from dot_esim_orders`);
    await sql(`update dot_payg_orders set paid_at='2026-12-01' where id=$1`,[second.id]);
    const minted:any[]=[];let mined=0,failSend=false,signFails=false;const seen=new Map<string,number>();
    const {keccak256}=await import('viem');
    const chain:any={nonce:async(tag:string)=>tag==='latest'?mined:Math.max(mined,...[...seen.values()].map(n=>n+1)),
      receipt:async(hash:string)=>{const n=seen.get(hash);return n!==undefined&&n<mined?{ok:true,final:true}:null},
      sign:async(to:string,units:bigint,nonce:number)=>{if(signFails)throw Error('Network fees are high');minted.push({to,units,nonce});return '0x'+Buffer.from(JSON.stringify([to,String(units),nonce])).toString('hex')},
      send:async(raw:any)=>{if(failSend)throw Error('offline');seen.set(keccak256(raw),JSON.parse(Buffer.from(raw.slice(2),'hex').toString())[2])}};
    const reward=async(id:string)=>(await sql('select * from dot_rewards where order_key=$1',['payg:'+id])).rows[0];
    await Promise.all([recordRewards(),recordRewards()]);assert.equal(await count('dot_rewards'),2,'earlier orders were not promised a reward');
    // Every account gets one wallet, and its key can always be opened again.
    const {createWallets,walletKey,openKey}=await import('./wallets');const {privateKeyToAccount}=await import('viem/accounts');
    process.env.CREDENTIAL_ENCRYPTION_KEY='w'.repeat(40);
    await Promise.all([createWallets(),createWallets(),createWallets()]);
    assert.equal(await count('dot_wallets'),await count('users'));assert.equal(await count('dot_wallet_keys'),await count('users'));
    const own=(await walletKey(user))!, saved=(await sql('select w.address,k.sealed_key from dot_wallets w join dot_wallet_keys k using(user_id) where user_id=$1',[user])).rows[0];
    assert.equal(own.address,saved.address);assert.equal(privateKeyToAccount(own.key).address,saved.address);
    assert.ok(!Buffer.from(saved.sealed_key,'base64').toString('latin1').includes(own.key.slice(2)),'stored encrypted');
    assert.throws(()=>openKey(saved.sealed_key,wallet),'sealed to its own address');
    process.env.CREDENTIAL_ENCRYPTION_KEY='x'.repeat(40);assert.throws(()=>openKey(saved.sealed_key,saved.address));process.env.CREDENTIAL_ENCRYPTION_KEY='w'.repeat(40);
    // A customer's own wallet is kept.
    await sql('update dot_wallets set address=$2 where user_id=$1',[user,wallet]);await createWallets();
    assert.equal((await sql('select address from dot_wallets where user_id=$1',[user])).rows[0].address,wallet);
    signFails=true;await mintRewards(chain,paidStill);assert.equal((await reward(first.id)).state,'waiting','waits for lower fees');signFails=false;
    // The send fails after the transaction is saved: the very same one is repeated.
    failSend=true;await mintRewards(chain,paidStill);assert.equal((await reward(first.id)).state,'sent');failSend=false;
    await Promise.all([mintRewards(chain,paidStill),mintRewards(chain,paidStill)]);await mintRewards(chain,paidStill);
    assert.deepEqual(minted,[{to:wallet,units:2066000000000000000n,nonce:0}],'signed once');assert.equal(seen.size,1);
    mined=1;await mintRewards(chain,paidStill);await mintRewards(chain,paidStill);
    assert.equal((await reward(first.id)).state,'minted');assert.equal(minted.length,1);assert.equal((await reward(third.id)).state,'waiting','not delivered yet');
    await sql(`update dot_payg_orders set state='issued' where id=$1`,[third.id]);
    await mintRewards(chain,async()=>true);assert.equal((await reward(third.id)).state,'canceled','a refunded payment earns nothing');
    // A used nonce without a receipt is never minted again by guesswork.
    await sql(`update dot_rewards set state='waiting' where order_key=$1`,['payg:'+third.id]);await mintRewards(chain,paidStill);seen.clear();mined=5;
    await mintRewards(chain,paidStill);assert.equal((await reward(third.id)).state,'review');await mintRewards(chain,paidStill);assert.equal(minted.length,2);
    await (await import('./guest.fixtures')).guestFixtures();
  }finally{await pool.end()}
});
