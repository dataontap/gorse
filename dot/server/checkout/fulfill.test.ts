// Run only through test-checkout.sh in a disposable socket-only database.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

test('fulfillment requires matching confirmed payment and never submits twice',{skip:!process.env.DOT_ISOLATED_CHECKOUT_TEST},async()=>{
  const {sessionPool:pool}=await import('@shared/db');
  const {acceptPayments,issuePaid,issueLine,findIdentity,NotStarted}=await import('./fulfill');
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
    await fixture('products',{id:'esim_beta',default_price:'testprice',active:true,livemode:false});
    await fixture('prices',{id:'testprice',product:'esim_beta',active:true,livemode:false,unit_amount:100,currency:'cad',type:'one_time'});
    assert.equal(await currentPrice(),'testprice');
    await sql(`insert into dot_esim_orders(id,user_id,session_id,price_id,live) values ($1,$2,'cs_test','testprice',false)`,[order,user]);
    const session={id:'cs_test',livemode:false,mode:'payment',client_reference_id:order,metadata:{order_id:order,sku:'esim_beta'},currency:'cad',amount_total:100,amount_subtotal:100,status:'complete',payment_status:'unpaid',payment_intent:'pi_test'};
    await fixture('checkout_sessions',session);
    await fixture('checkout_session_line_items',{id:'testitem',checkout_session:'cs_test',price:'testprice',quantity:1,amount_total:100,currency:'cad'});
    await acceptPayments();assert.equal(await state(),'open');
    session.payment_status='paid';
    for(const [column,invalid] of [['currency','usd'],['amount_total',99],['client_reference_id','other'],['livemode',true],['status','expired']] as const){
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
    await sql(`alter table users add email text,add first_name text,add last_name text,add enabled boolean default true,add role text default 'user',
      add oxio_end_user_id text,add oxio_line_id text,add oxio_sync_status text,add oxio_last_sync_env text,add oxio_last_sync_at timestamptz`);
    await sql(`create table auth_identities(user_id varchar,verified_email text,revoked_at timestamptz)`);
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
    await assert.rejects(issueLine(user,{...api,get:async()=>{throw Error('down')}}),NotStarted);
    const status=async(override={})=>(await findIdentity(user,'known@example.test',{...api,...override})).status;
    assert.equal(await status(),'known');
    assert.equal(await status({get:async()=>({...customer,brandId:'other'})}),'conflict');
    assert.equal(await status({get:async()=>({...customer,email:'someone@example.test'})}),'conflict');
    await sql(`insert into users(id,oxio_end_user_id) values('other','eu1')`);
    assert.equal(await status(),'conflict','another account keeps its own mobile identity');
    assert.equal(lines.length,3);
  }finally{await pool.end()}
});
