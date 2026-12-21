import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { applicationPool } from "../shared/db";
import { automaticReloadRuntimeBlocker } from "../server/auto-reload-live-test-decision";
import { listBrandReloadRows, editBrandReload } from "../server/auto-reload-brands";
import { canActivateNativeManualTopUp } from "../server/native-manual-topup";
import { readFile } from "node:fs/promises";

test("default-on runtime does not require test keys or approved brands",()=>{
  assert.equal(automaticReloadRuntimeBlocker({NODE_ENV:"production",OXIO_ENV:"production"}),null);
  assert.match(automaticReloadRuntimeBlocker({NODE_ENV:"production",OXIO_ENV:"production",APP_SKIP_AUTOMATIC_JOBS:"1"})!,/paused/);
});
test("production ingress delegates without the retired test enable switch",async()=>{
  const source=await readFile(new URL("../server/index.ts",import.meta.url),"utf8");
  const ingress=source.slice(source.indexOf("mountOxioUsageReceiver(app"),source.indexOf('// Public and database-free'));
  assert.match(ingress,/observeBrandReload\(value\)/);
  assert.doesNotMatch(ingress,/OXIO_AUTO_RELOAD_LIVE_TEST_ENABLED/);
});

test("existing/new brands default on; organization scopes, opt-outs and conflicts persist",async()=>{
  assert.notEqual(process.env.NODE_ENV,"production");
  assert.notEqual(process.env.REPLIT_DEPLOYMENT,"1");
  const schema=`reload_brand_fixture_${randomUUID().replaceAll("-","")}`;
  const query=applicationPool.query.bind(applicationPool);
  await query(`CREATE SCHEMA ${schema}`);
  const pool=new Pool({...applicationPool.options,options:`-c search_path=${schema},public`});
  const replacements:any[]=[];
  const originalEnv=process.env.OXIO_ENV;
  process.env.OXIO_ENV="staging";
  try{
    for(const table of ["brands","organizations","users","auto_reload_brand_settings","oxio_lines","user_subscriptions","plans","auto_reload_live_items","auto_reload_live_runs"]){
      await query(`CREATE TABLE ${schema}.${table} (LIKE public.${table} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`);
    }
    replacements.push(mock.method(applicationPool,"query",(...args:any[])=>(pool.query as any)(...args)));
    replacements.push(mock.method(applicationPool,"connect",(...args:any[])=>(pool.connect as any)(...args)));
    const orgA=randomUUID(),orgB=randomUUID(),a=randomUUID(),b=randomUUID();
    await pool.query("INSERT INTO organizations(id,name) VALUES($1,'Fixture A'),($2,'Fixture B')",[orgA,orgB]);
    await pool.query("INSERT INTO brands(id,name,organization_id) VALUES($1,'Fixture A',$2)",[a,orgA]);
    let all=await listBrandReloadRows(null);
    assert.equal(all.find(r=>r.local_brand_id===a)?.enabled,true);
    await pool.query("INSERT INTO brands(id,name,organization_id) VALUES($1,'Fixture B',$2)",[b,orgB]);
    assert.equal((await listBrandReloadRows(orgA)).length,1);
    assert.equal((await listBrandReloadRows(orgB))[0].enabled,true);
    all=await listBrandReloadRows(null);
    const row=all.find(r=>r.local_brand_id===a)!;
    // Fixture LIKE tables deliberately omit foreign keys, actor is synthetic.
    await editBrandReload(row,randomUUID(),{version:row.version,enabled:false});
    assert.equal((await listBrandReloadRows(orgA))[0].enabled,false);
    await assert.rejects(()=>editBrandReload(row,randomUUID(),{version:row.version,enabled:true}),/changed/);
    const fresh=(await listBrandReloadRows(orgA))[0];
    await editBrandReload(fresh,randomUUID(),{version:fresh.version,enabled:true});
    assert.equal((await listBrandReloadRows(orgA))[0].enabled,true);
    const carrier=randomUUID(),trigger=randomUUID(),usage=randomUUID();
    await pool.query(`INSERT INTO plans(id,name,eligibility,country,plan_class,recurrence,duration,price,currency,plan_identifier,service_profile_id,brand_id)
      VALUES($1,'Fixture','Individual',ARRAY['US'],'Base','OneTime','30Days',10,'USD','fixture','fixture',$2)`,[randomUUID(),b]);
    const plan=(await pool.query("SELECT id FROM plans WHERE brand_id=$1",[b])).rows[0].id;
    const owner=randomUUID(),line=randomUUID();
    await pool.query("INSERT INTO user_subscriptions(id,user_id,plan_id,status) VALUES(1,$1,$2,'active')",[owner,plan]);
    await pool.query(`INSERT INTO oxio_lines(id,line_id,user_id,subscription_id,brand_id,oxio_environment,status,oxio_end_user_id,country_code)
      VALUES($1,$2,$3,1,$4,'staging','ACTIVATED','fixture','US')`,[randomUUID(),line,owner,carrier]);
    let binding=(await listBrandReloadRows(orgB))[0];
    assert.equal(binding.carrier_brand_id,carrier);
    await pool.query("INSERT INTO auto_reload_live_runs(slot,test_key,brand_id,trigger_id,usage_trigger_id) VALUES(3,$1,$2,$3,$4)",
      [binding.run_key,carrier,trigger,usage]);
    await editBrandReload(binding,randomUUID(),{version:binding.version,carrierBrandId:null,triggerId:null,usageTriggerId:null});
    binding=(await listBrandReloadRows(orgB))[0];
    assert.equal(binding.carrier_brand_id,null,"explicit carrier clearing must survive discovery");
    const newCarrier=randomUUID();
    await editBrandReload(binding,randomUUID(),{version:binding.version,carrierBrandId:newCarrier,triggerId:trigger,usageTriggerId:usage});
    assert.equal((await pool.query("SELECT brand_id FROM auto_reload_live_runs WHERE test_key=$1",[binding.run_key])).rows[0].brand_id,newCarrier);
    binding=(await listBrandReloadRows(orgB))[0];
    await editBrandReload(binding,randomUUID(),{version:binding.version,triggerId:null,usageTriggerId:null});
    assert.equal((await listBrandReloadRows(orgB))[0].trigger_id,null);
    await pool.query("INSERT INTO auto_reload_live_items(id,test_key,line_id,user_id,carrier_line_id,snapshot) VALUES($1,$2,$3,$4,$5,'{}')",
      [randomUUID(),binding.run_key,randomUUID(),owner,line]);
    binding=(await listBrandReloadRows(orgB))[0];
    await assert.rejects(()=>editBrandReload(binding,randomUUID(),{version:binding.version,carrierBrandId:randomUUID()}),/purchase history/);
    // Compatibility import must not restore trigger IDs explicitly cleared by
    // an operator, even when its carrier matches the legacy deployment binding.
    const keys=["BRAND_ID","TRIGGER_ID","USAGE_TRIGGER_ID"].map(k=>`OXIO_AUTO_RELOAD_LIVE_TEST_${k}`);
    const saved=keys.map(k=>process.env[k]);
    try {
      process.env.OXIO_ENV="production";
      keys.forEach((k,i)=>{process.env[k]=[newCarrier,trigger,usage][i];});
      await pool.query("UPDATE auto_reload_brand_settings SET scope_id=$2,environment='production' WHERE scope_id=$1",
        [binding.scope_id,`production:${b}`]);
      const cleared=(await listBrandReloadRows(orgB))[0];
      assert.equal(cleared.carrier_brand_id,newCarrier);
      assert.equal(cleared.trigger_id,null,"legacy trigger import must preserve explicit clears");
      assert.equal(cleared.usage_trigger_id,null);
    } finally {
      keys.forEach((k,i)=>{if(saved[i]===undefined)delete process.env[k];else process.env[k]=saved[i];});
      process.env.OXIO_ENV="staging";
    }
  }finally{
    replacements.forEach(r=>r.mock.restore());
    if(originalEnv===undefined)delete process.env.OXIO_ENV;else process.env.OXIO_ENV=originalEnv;
    await pool.end();await query(`DROP SCHEMA ${schema} CASCADE`);
  }
});

test("automatic native activation needs independently verified durable fence",()=>{
  const input={status:"created",eventType:"topup_activated",verifiedPlan:true,
    metadata:{fulfillmentPath:"oxio_native_manual",topUp:true,source:"auto_reload",attachOutcome:"attached",lineId:"fixture",reservationToken:"fixture"}};
  assert.equal(canActivateNativeManualTopUp(input),false);
  assert.equal(canActivateNativeManualTopUp({...input,automaticFenceVerified:true}),true);
});
