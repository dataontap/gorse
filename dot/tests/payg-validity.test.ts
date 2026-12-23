import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {ValidityEditor} from '../client/src/components/plan-wizard/payg-validity';
import express from 'express';
import {validityRevision, registerPaygValidity, unrestrictedCatalog} from '../server/payg-validity';
import {userPlanBody} from '../server/oxio-client';
import {readFileSync} from 'node:fs';
import {featuredCheckoutUrl,GLOBAL_PAYG_ID} from '../shared/global-templates';
import {PAYG_TEMPLATE_CORRECTION_SQL} from '../server/payg-catalog-correction';

Object.assign(globalThis,{React});
test('only unscoped real Owners and Admins outside preview can stage',()=>{
  function allowed(role:string, viewAsRole?:string, scoped=false){
    return unrestrictedCatalog({user:{role}, session:{viewAsRole},brandAccess:{scoped,realRole:role}, isAuthenticated:()=>true} as any);
  }
  for(const role of ['admin','owner']) {
    assert.ok(allowed(role));
    assert.ok(!allowed(role,undefined,true));
    for(const preview of ['user','admin','brandadmin','tester','partner']) assert.ok(!allowed(role,preview));
  }
  for(const role of ['brandadmin','agent','user','partner','curp','tester']) assert.ok(!allowed(role));
});

test('custom request uses the existing plan ID only as parent; legacy requests stay fixed',()=>{
  assert.deepEqual(userPlanBody(GLOBAL_PAYG_ID),{plan:{planId:GLOBAL_PAYG_ID}});
  assert.deepEqual(userPlanBody(GLOBAL_PAYG_ID,315360000),{plan:{parentPlanId:GLOBAL_PAYG_ID,duration:315360000}});
  assert.throws(()=>userPlanBody('other',315360000));
  assert.throws(()=>userPlanBody(GLOBAL_PAYG_ID,30));
});

const phase = process.env.DOT_VALIDITY_PHASE;
test(`isolated 10 GB validity: ${phase}`,{skip:!phase},async()=>{
  assert.match(new URL(process.env.DOT_DATABASE_URL!).searchParams.get('host')||'',/^\/tmp\/dot-validity\.[a-zA-Z0-9]+$/);
  const {sessionPool} = await import('../shared/db');
  const client=await sessionPool.connect();
  try {
    const {seedGlobalPlanTemplates}=await import('../server/plan-seed');
    if(phase==='stage') {
      await client.query(`CREATE TABLE templates(template_uid text,name text,description text,plan_data json,associated_ids jsonb,is_global boolean);
        CREATE TABLE plans(id text,plan_identifier text,version int,is_global boolean,duration text,custom_duration int,general_data_amount int,general_data_unit text,voice_type text,sms_type text,voice_minutes int,sms_count int,plan_class text,recurrence text);
        CREATE TABLE history AS SELECT '2026-02-01'::date billing_end, '2026-02-01'::date expires_at`);
      await seedGlobalPlanTemplates(client);
      await client.query(`INSERT INTO plans VALUES($1,'PLAN-PAYG-GLOBAL-001',1,true,'CalendarMonth',NULL,1,'GB','NoVoice','NoSMS',0,0,'Base','PayAsYouGo')`,[GLOBAL_PAYG_ID]);
      // Reproduce a database left with the old correction and apply the real upgrade twice.
      await client.query(`ALTER TABLE templates ADD updated_at timestamp;
        ALTER TABLE plans ADD updated_at timestamp, ADD name text, ADD description text, ADD eligibility text,
          ADD country text[], ADD enable_roaming boolean, ADD enable_hotspot boolean, ADD roaming_type text,
          ADD price numeric, ADD currency text, ADD status text DEFAULT 'inactive', ADD service_profile_id int;
        CREATE TABLE service_profiles(id serial,code text unique,name text,description text,country text,category text,
          enabled_services json,optional_services json,connectivity json,sim_type text,is_active boolean,is_system boolean)`);
      await client.query(`UPDATE templates SET plan_data=(plan_data::jsonb - 'customDuration') ||
        '{"generalDataAmount":1,"duration":"CalendarMonth"}'::jsonb WHERE plan_data->>'oxioPlanId'=$1`,[GLOBAL_PAYG_ID]);
      assert.equal((await validityRevision(client,'production',true,'fixture')).editable,false);
      const upgrade=readFileSync(new URL('../payg-plan.sql',import.meta.url),'utf8');
      await client.query(upgrade);
      const repeated=await client.query(upgrade);
      assert.ok(repeated.every((r:{rowCount:number})=>r.rowCount===0));
      for(const name of ['templates','plans','history']) await client.query(`CREATE TABLE original_${name} AS TABLE ${name}`);
    } else assert.equal(await seedGlobalPlanTemplates(client),0);
    const featured=await client.query(`SELECT template_uid AS "templateUid", plan_data FROM templates WHERE is_global`);
    assert.deepEqual(featured.rows.map(t=>featuredCheckoutUrl(t,t.plan_data)).filter(Boolean),['/checkout?plan=global-payg']);
    await exerciseApi();
    const state=await validityRevision(client,'production',true,'fixture');
    const render=(data:typeof state,details:boolean)=>renderToStaticMarkup(React.createElement(QueryClientProvider,{client:new QueryClient()},React.createElement(ValidityEditor,{state:data,details,openDetails:()=>{}})));
    assert.match(render(state,true),/10 GB data only/);
    assert.match(render(state,true),/Save validity draft/);
    assert.match(render(state,true),/value="315360000"/);
    assert.match(render(state,false),/Unverified/);
    const seconds=315360000;
    const proof={customizableParentId:GLOBAL_PAYG_ID,binding:state.binding,source:'Simulated only',maximum:seconds,approvedSeconds:seconds,start:'activation',unit:'seconds',validFrom:1,validUntil:Date.now()+60000};
    const input={binding:proof.binding,source:proof.source,seconds,selection:'maximum'};
    const run=(body?:unknown, evidence=[proof])=>validityRevision(client,'production',true,'fixture',body,evidence);
    if(phase==='stage') {
      await assert.rejects(run(input,[]));
      for(const change of [{customizableParentId:'other'},{validUntil:1},{binding:'wrong'},{unit:'days'},{start:'order'},{maximum:seconds-1},{maximum:seconds+1}])
        await assert.rejects(run(input,[{...proof,...change}]));
      for(const bad of [0,-1,seconds-1,seconds+1,1.5,'315360000',null]) await assert.rejects(run({...input,seconds:bad}));
      await assert.rejects(run({...input,price:10}));
      await assert.rejects(validityRevision(client,'staging',false,'fixture',input,[proof]));
      assert.equal((await run({...input,selection:'custom'})).saved?.seconds,seconds);
      await run(input);
    }
    const reopened=await run();
    assert.deepEqual(reopened.saved,{selection:'maximum',seconds});
    for(const details of [true,false]) assert.match(render(reopened,details),/Maximum · 315360000 seconds/);
    const activation=Date.parse('2026-01-01T00:00:00Z');
    const expiry=activation+reopened.saved!.seconds*1000;
    assert.equal(new Date(expiry).toISOString(),'2035-12-30T00:00:00.000Z');
    assert.deepEqual([315359999999,315360000000].map(elapsed=>activation+elapsed<expiry),[true,false]);
    for(const name of ['templates','plans','history']) assert.equal((await client.query(`SELECT to_jsonb(a) FROM ${name} a ORDER BY 1`)).rows.map(r=>JSON.stringify(r)).join(),(await client.query(`SELECT to_jsonb(a) FROM original_${name} a ORDER BY 1`)).rows.map(r=>JSON.stringify(r)).join());
    if(phase==='reopen') {
      await client.query(PAYG_TEMPLATE_CORRECTION_SQL,[GLOBAL_PAYG_ID]);
      assert.equal((await run()).editable,true, 'legacy correction must leave the 10 GB offer alone');
      await client.query(`UPDATE templates SET plan_data=jsonb_set(plan_data::jsonb,'{generalDataAmount}','1') WHERE plan_data->>'oxioPlanId'=$1`,[GLOBAL_PAYG_ID]);
      assert.equal((await run()).editable,false);
      assert.equal((await run()).carrierRequest,null);
      await client.query('UPDATE templates SET plan_data=o.plan_data FROM original_templates o WHERE templates.template_uid=o.template_uid');
      await client.query('UPDATE plans SET version=2');
      assert.equal((await run()).saved,null);
      await assert.rejects(run(input));
    }
  } finally {client.release();await sessionPool.end();}
});


test('validity API denies restricted writes before reading the catalog', async()=>{
  const app=express();
  const session={role:'owner',viewAsRole:'admin',scoped:false};
  app.use((req,_res,next)=>{
    Object.assign(req,{user:{role:session.role,id:'fixture'},session:{viewAsRole:session.viewAsRole},
      brandAccess:{realRole:session.role,scoped:session.scoped},isAuthenticated:()=>true});
    next();
  });
  registerPaygValidity(app);
  const server=app.listen(0,'127.0.0.1');
  try {
    await new Promise<void>(resolve=>server.once('listening',resolve));
    const address=server.address();
    assert.ok(address && typeof address==='object');
    const url=`http://127.0.0.1:${address.port}/api/admin/global-payg/validity`;
    for(const context of [session,{role:'owner',scoped:true},{role:'brandadmin'},{role:'user'}]) {
      Object.assign(session,{...context,viewAsRole:'viewAsRole' in context ? context.viewAsRole : '',scoped:context.scoped??false});
      for(const method of ['GET','PATCH','POST']) {
        const response=await fetch(url,{method});
        assert.equal(response.status,403);
        await response.text();
      }
    }
  } finally {server.close();}
});

async function exerciseApi(){
  const app=express();
  app.use(express.json());
  let role='owner';
  app.use((req,_res,next)=>{
    Object.assign(req,{user:{role,id:'fixture'},session:{},brandAccess:{realRole:role,scoped:false},isAuthenticated:()=>true});
    next();
  });
  registerPaygValidity(app);
  const server=app.listen(0,'127.0.0.1');
  try {
    await new Promise<void>(resolve=>server.once('listening',resolve));
    const address=server.address();
    assert.ok(address && typeof address==='object');
    const url=`http://127.0.0.1:${address.port}/api/admin/global-payg/validity`;
    const get=async()=>{
      const response=await fetch(url);
      assert.equal(response.status,200);
      return response.json();
    };
    const state=await get();
    assert.equal(state.editable,true);
    const draft={duration:'Custom',customDuration:315360000};
    if(phase==='stage') {
      assert.equal(state.draft,null);
      const edit={binding:state.binding,...draft};
      const submit=(body:object,method='PATCH')=>fetch(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      for(const changes of [{parentPlanId:'other'},{customDuration:31536000},{binding:'old'},{generalDataAmount:1},{source:'self-reported'},{approved:true}])
        assert.equal((await submit({...edit,...changes})).status,409);
      assert.equal((await submit(edit,'POST')).status,409);
      for(role of ['owner','admin']) {
        const response=await submit(edit);
        assert.equal(response.status,200);
        assert.deepEqual((await response.json()).draft,draft);
      }
    }
    const loaded=await get();
    assert.deepEqual(loaded.draft,draft);
    assert.deepEqual(loaded.carrierRequest,{plan:{parentPlanId:GLOBAL_PAYG_ID,duration:315360000}});
    assert.equal(loaded.saved,null);
    assert.equal(loaded.maximum,null);
    assert.equal(loaded.current,'315360000 seconds');
  } finally {server.close();}
}

test('PAYG checkout explains the one-time 10 GB term and replacement risk', async()=>{
  const {default:Checkout}=await import('../client/src/dot/PaygCheckout');
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:{location:{search:'?plan=global-payg'}}});
  try {
    const markup=renderToStaticMarkup(React.createElement(Checkout));
    for(const term of ['10 GB','10 years','3,650 days','from activation','No monthly renewal','US$20.00','may replace'])assert.ok(markup.includes(term),term);
    assert.doesNotMatch(markup,/30 days/);
  } finally {
    if(previous)Object.defineProperty(globalThis,'window',previous);
    else Reflect.deleteProperty(globalThis,'window');
  }
});
