import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import express from "express";
import { sessionPool, applicationPool } from "../shared/db";
import { Pool } from "pg";
import { communicationsRouter } from "../server/routes-communications";
import { subscriberRouter } from "../server/routes-subscriber";
import { communicationsScopeKey, readCommunications, saveCommunications } from "../server/communications-policy-service";
import { defaultCommunicationsPolicy, planCommunicationsSchema } from "../shared/communications-policy";
import { getOxioConfig } from "../server/oxio-client";
import { upsertUserPreferences, deployPlan, updatePlan } from "../server/storage";
import { sql } from "drizzle-orm";
import { transactionDb } from "../shared/db";

test("profile persistence, exact scope, conflicts, inherited policies, reviews and privacy on real development DB", async () => {
  assert.notEqual(process.env.NODE_ENV,"production","This fixture test is development-only");
  assert.notEqual(process.env.REPLIT_DEPLOYMENT,"1","Never run this fixture test on a deployment");
  const mark = randomUUID();
  const isolatedSchema=`communications_fixture_${mark.replaceAll("-","")}`;
  const originalQuery=sessionPool.query.bind(sessionPool);
  const isolated=new Pool({ ...sessionPool.options, options:`-c search_path=${isolatedSchema},public` });
  await originalQuery(`CREATE SCHEMA ${isolatedSchema}`);
  const fixtureTables=(await originalQuery("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")).rows.map(row=>row.table_name as string);
  for (const table of fixtureTables) {
    assert.match(table,/^[a-zA-Z0-9_]+$/);
    // Native PostgreSQL constraints/defaults and all ORM-selected columns,
    // without app catalog/provisioning triggers on unrelated live tables.
    await originalQuery(`CREATE TABLE ${isolatedSchema}.${table} (LIKE public.${table} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`);
  }
  await originalQuery(`CREATE SEQUENCE ${isolatedSchema}.subscription_fixture_seq`);
  await originalQuery(`ALTER TABLE ${isolatedSchema}.user_subscriptions ALTER COLUMN id SET DEFAULT nextval('${isolatedSchema}.subscription_fixture_seq')`);
  const replacements=[
    mock.method(sessionPool,"query",(...args:any[])=>(isolated.query as any)(...args)),
    mock.method(sessionPool,"connect",(...args:any[])=>(isolated.connect as any)(...args)),
    mock.method(applicationPool,"query",(...args:any[])=>(isolated.query as any)(...args)),
    mock.method(applicationPool,"connect",(...args:any[])=>(isolated.connect as any)(...args)),
  ];
  const owner=randomUUID(), subscriber=randomUUID(), other=randomUUID(), reviewer=randomUUID(), wrongReviewer=randomUUID();
  const org=randomUUID(), otherOrg=randomUUID(), brand=randomUUID(), otherBrand=randomUUID();
  const planId=randomUUID(), otherPlan=randomUUID(), line=`synthetic-routing-${mark}`, otherLine=`synthetic-other-${mark}`;
  const serviceProfileId=randomUUID();
  const environment=getOxioConfig().environment;
  let subscriptionId=0, otherSubscription=0;
  const planPolicy=planCommunicationsSchema.parse({
    editable:["voice","schedule","sms","mms","restrictions","ai","compliance"],
    entitlements:["voice","sms"], aiEntitlements:["sentiment","summaries","draft_replies"],
  });
  const app=express();
  app.use(express.json({limit:"32kb"}));
  app.set("trust proxy",1);
  app.use((req:any,_res,next)=>{
    req.user={id:req.headers["x-fixture-actor"]??subscriber,role:req.headers["x-fixture-role"]??"user"};
    req.session={};req.isAuthenticated=()=>true;next();
  });
  app.use("/communications",communicationsRouter);
  app.use("/api/v1",subscriberRouter);
  const server=app.listen(0,"127.0.0.1");
  await new Promise<void>(resolve=>server.once("listening",resolve));
  const port=(server.address() as any).port;
  const call=async(path:string,method="GET",body?:unknown,actor=subscriber,role="user")=>{
    const r=await fetch(`http://127.0.0.1:${port}${path.startsWith("/api/")?path:`/communications${path}`}`,{
      method,headers:{"content-type":"application/json","x-fixture-actor":actor,"x-fixture-role":role,
        "x-forwarded-for":`127.0.1.${[subscriber,owner,other,reviewer,wrongReviewer].indexOf(actor)+1}`},
      ...(body?{body:JSON.stringify(body)}:{}),
    });
    return {status:r.status,body:await r.json()};
  };
  try {
    await sessionPool.query(await readFile(new URL("../migrations/0033_communications_policy.sql",import.meta.url),"utf8"));
    await sessionPool.query("INSERT INTO organizations(id,name) VALUES($1,$2),($3,$4)",[org,`Synthetic routing ${mark}`,otherOrg,`Synthetic other ${mark}`]);
    await sessionPool.query("INSERT INTO brands(id,name,organization_id) VALUES($1,$2,$3),($4,$5,$6)",[brand,"Synthetic routing",org,otherBrand,"Synthetic other",otherOrg]);
    await sessionPool.query("INSERT INTO service_profiles(id,code,name,country,category,enabled_services,optional_services,connectivity,sim_type) VALUES($1,$2,'Synthetic routing fixture','Global','consumer','[]','[]','[]','eSIM')",[serviceProfileId,`routing-${mark}`]);
    for (const [id,role,organizationId] of [[owner,"owner",org],[subscriber,"user",org],[other,"user",otherOrg],[reviewer,"admin",org],[wrongReviewer,"admin",otherOrg]]) {
      await sessionPool.query("INSERT INTO users(id,email,name,role,organization_id) VALUES($1,$2,$3,$4,$5)",[id,`${id}@communications-fixture.local`,"Synthetic routing fixture",role,organizationId]);
    }
    for (const [id,b] of [[planId,brand],[otherPlan,otherBrand]]) await sessionPool.query(`
      INSERT INTO plans(id,name,eligibility,country,plan_class,recurrence,duration,price,status,brand_id,communications_routing,service_profile_id)
      VALUES($1,'Synthetic routing fixture','Individual',ARRAY['United States'],'Base','Subscription','30Days',0,'active',$2,$3,$4)
    `,[id,b,planPolicy,serviceProfileId]);
    subscriptionId=(await sessionPool.query("INSERT INTO user_subscriptions(user_id,plan_id) VALUES($1,$2) RETURNING id",[subscriber,planId])).rows[0].id;
    otherSubscription=(await sessionPool.query("INSERT INTO user_subscriptions(user_id,plan_id) VALUES($1,$2) RETURNING id",[other,otherPlan])).rows[0].id;
    for (const [user,sub,lineId] of [[subscriber,subscriptionId,line],[other,otherSubscription,otherLine]]) await sessionPool.query(`
      INSERT INTO oxio_lines(user_id,subscription_id,line_id,oxio_end_user_id,oxio_environment,country_code)
      VALUES($1,$2,$3,'synthetic-no-carrier-enduser',$4,'US')
    `,[user,sub,lineId,environment]);
    const scope={subscriptionId,lineId:line};
    const initial=await call(`/scopes`);
    assert.equal(initial.status,200); assert.equal(initial.body.scopes.length,1);
    const p=defaultCommunicationsPolicy(); p.enabled=true; p.voice.forwarding.busy="+12025550123"; p.sms.inbound=true;
    p.ai.uses=["sentiment"]; p.ai.processingConsent=true; p.ai.providerProcessing=true;
    const customize="/api/v1/me/plans/customize";
    // Combined submissions are rejected atomically, before any profile/catalog
    // success; every remaining editable control has its own reviewable path.
    const combined=await call(customize,"POST",{parentPlanId:planId,...scope,expectedRevision:0,
      communicationsRouting:{...planPolicy,defaults:p},enableRoaming:true});
    assert.equal(combined.status,409);assert.match(combined.body.message,/separately/);
    assert.equal((await readCommunications(subscriber,subscriptionId,line)).revision,0);
    assert.equal((await sessionPool.query("SELECT count(*)::int AS n FROM plans WHERE parent_plan_id=$1",[planId])).rows[0].n,0);
    const legacy=await call(customize,"POST",{parentPlanId:planId,enableAdvancedCallRouting:true});
    assert.equal(legacy.status,409);assert.match(legacy.body.message,/read-only/);
    const ordinary=await call(customize,"POST",{parentPlanId:planId,enableRoaming:true,roamingCoverage:"allCountries"});
    assert.equal(ordinary.status,201,JSON.stringify(ordinary.body));
    assert.equal(ordinary.body.enableRoaming,true);assert.equal(ordinary.body.status,"pending");
    assert.equal(ordinary.body.parentPlanId,planId);
    assert.equal((await sessionPool.query("SELECT count(*)::int AS n FROM communications_policy_history WHERE pending_plan_id=$1",[ordinary.body.id])).rows[0].n,0);
    // A standard plan-review rejection is independently dispositioned without
    // changing the current subscription or swallowing the personal request.
    await updatePlan(ordinary.body.id,{status:"draft",versionNotes:"Synthetic standard plan review rejection"} as any);
    assert.equal((await sessionPool.query("SELECT status FROM plans WHERE id=$1",[ordinary.body.id])).rows[0].status,"draft");
    assert.equal((await sessionPool.query("SELECT plan_id FROM user_subscriptions WHERE id=$1",[subscriptionId])).rows[0].plan_id,planId);
    assert.equal((await readCommunications(subscriber,subscriptionId,line)).revision,0);
    // Preserve pre-existing personal voice assets and call handling.
    await sessionPool.query("INSERT INTO user_preferences(user_id,custom_preferences) VALUES($1,$2)",[subscriber,{voiceClone:{id:"synthetic-private-voice",status:"ready"},acrCallHandlingRules:{quiet_window:{enabled:true}}}]);
    const saved=await call(customize,"POST",{parentPlanId:planId,...scope,expectedRevision:0,communicationsRouting:{...planPolicy,defaults:p}});
    assert.equal(saved.status,201,JSON.stringify(saved.body));
    assert.equal(saved.body.revision,1); assert.equal(saved.body.state,"pending_review");
    assert.equal(saved.body.verified,null); assert.equal(saved.body.resolved.networkActive,false);
    const pending=saved.body.pendingPlanId;
    assert.ok(pending);
    const prefs=(await sessionPool.query("SELECT custom_preferences FROM user_preferences WHERE user_id=$1",[subscriber])).rows[0].custom_preferences;
    assert.equal(prefs.voiceClone.id,"synthetic-private-voice");
    assert.equal(prefs.acrCallHandlingRules.quiet_window.enabled,true);
    const key=communicationsScopeKey({...scope,brandId:brand,environment});
    assert.equal(prefs.communications[key].requested.voice.forwarding.busy,p.voice.forwarding.busy);
    const catalog=(await sessionPool.query("SELECT communications_routing FROM plans WHERE id=$1",[pending])).rows[0].communications_routing;
    assert.equal(catalog.defaults.voice.forwarding.busy,"","Personal destination never enters catalog draft");
    for (let session=0;session<3;session++) {
      // New HTTP requests have no browser/session-local state: independently
      // reconstruct the profile and return the durable requested values.
      const fresh=await call(`?subscriptionId=${subscriptionId}&lineId=${line}`);
      assert.equal(fresh.body.requested.voice.forwarding.busy,p.voice.forwarding.busy);
    }
    const another=await call(`?subscriptionId=${subscriptionId}&lineId=${line}`,"GET",undefined,other);
    assert.equal(another.status,404);
    assert.equal((await call("/save","POST",{...scope,expectedRevision:0,policy:p,submit:true})).status,409);
    const oldScope=await call(`?subscriptionId=${otherSubscription}&lineId=${line}`);
    assert.equal(oldScope.status,404);
    const badSave=await call("/save","POST",{...scope,expectedRevision:1,policy:{...p,voice:{...p.voice,maxHops:100}},submit:true});
    assert.equal(badSave.status,400);
    assert.equal((await readCommunications(subscriber,subscriptionId,line)).revision,1);
    assert.equal((await call("/review-queue","GET",undefined,owner,"owner")).status,403,"Owner role alone cannot reveal evidence");
    assert.equal((await call("/reviewers","PUT",{organizationId:org,reviewerId:wrongReviewer,enabled:true},owner,"owner")).status,403);
    assert.equal((await call("/reviewers","PUT",{organizationId:org,reviewerId:reviewer,enabled:true},owner,"owner")).status,200);
    const queue=await call("/review-queue","GET",undefined,reviewer,"admin");
    assert.equal(queue.status,200); assert.equal(queue.body.items.length,1);
    assert.equal((await call(`/review/${pending}`,"POST",{decision:"approve",expectedRevision:1,note:"Synthetic scoped review only"},wrongReviewer,"admin")).status,403);
    const approved=await call(`/review/${pending}`,"POST",{decision:"approve",expectedRevision:1,note:"Synthetic scoped review only"},reviewer,"admin");
    assert.equal(approved.status,200,JSON.stringify(approved.body)); assert.equal(approved.body.networkActive,false);
    assert.equal((await call(`/review/${pending}`,"POST",{decision:"approve",expectedRevision:1,note:"Duplicate review"},reviewer,"admin")).status,409);
    assert.equal((await call(`/provision/${pending}`,"POST",{},reviewer,"admin")).status,409);
    const ops=await sessionPool.query("SELECT o.status FROM communications_operations o JOIN communications_policy_history h ON h.id=o.history_id WHERE h.pending_plan_id=$1",[pending]);
    assert.equal(ops.rows[0].status,"blocked");
    await assert.rejects(()=>deployPlan(pending),/not deployable/);
    // Generic preference updates cannot erase or forge server-owned keys.
    await upsertUserPreferences({userId:subscriber,customPreferences:{color:"blue",communications:{forged:true},voiceClone:{id:"not-owned"}}} as any);
    const kept=(await sessionPool.query("SELECT custom_preferences FROM user_preferences WHERE user_id=$1",[subscriber])).rows[0].custom_preferences;
    assert.equal(kept.voiceClone.id,"synthetic-private-voice"); assert.equal(kept.communications[key].revision,1);
    // A plan entitlement change retains requests but resolves the new locks.
    const changed=planCommunicationsSchema.parse({entitlements:["sms"]});
    await sessionPool.query("UPDATE plans SET communications_routing=$1 WHERE id=$2",[changed,planId]);
    const retained=await readCommunications(subscriber,subscriptionId,line);
    assert.equal(retained.requested.voice.forwarding.busy,p.voice.forwarding.busy);
    assert.equal(retained.resolved.effective.voice.forwarding.busy,"");
    await sessionPool.query("UPDATE plans SET communications_routing=$1 WHERE id=$2",[planPolicy,planId]);
    // Cross-session concurrent requests: one exact revision wins.
    const contenders=await Promise.allSettled([0,1].map(()=>saveCommunications(subscriber,{...scope,expectedRevision:1,policy:p,submit:false})));
    assert.equal(contenders.filter(v=>v.status==="fulfilled").length,1);
    assert.equal(contenders.filter(v=>v.status==="rejected").length,1);
    const disabled={...p,enabled:false};
    const disable=await saveCommunications(subscriber,{...scope,expectedRevision:2,policy:disabled,submit:true});
    assert.equal(disable.state,"pending_review"); assert.equal(disable.verified,null);
    const rollback=await saveCommunications(subscriber,{...scope,expectedRevision:3,policy:p,submit:true});
    assert.equal(rollback.revision,4); assert.equal(rollback.state,"pending_review");
    // No authenticated callback contract means no media acceptance whatsoever.
    for (const path of ["/callback","/media","/messages","/analysis","/export"]) {
      assert.equal((await call(path,"POST",{transcript:"synthetic do-not-store"})).status,409);
    }
    // Samples retain honest coverage and no inferred legal/medical conclusions.
    const sample=await call("/sample","POST",scope);
    assert.equal(sample.body.synthetic,true); assert.equal(sample.body.aggregate.population,3);
    assert.equal(sample.body.aggregate.scored,2); assert.equal(sample.body.aggregate.denominator,2);
    const queued=await call("/sample/escalate","POST",scope);
    assert.equal(queued.status,200,JSON.stringify(queued.body)); assert.equal(queued.body.synthetic,true);
    const evidence=await call("/evidence-queue","GET",undefined,reviewer,"admin");
    assert.equal(evidence.status,200); assert.equal(evidence.body.items.length,1);
    const evidenceId=evidence.body.items[0].id;
    assert.equal((await call(`/evidence/${evidenceId}/resolve`,"POST",{decision:"dismissed",note:"Synthetic example only"},wrongReviewer,"admin")).status,403);
    assert.equal((await call(`/evidence/${evidenceId}/lifecycle`,"POST",{action:"hold",reason:"Synthetic retention test"},reviewer,"admin")).status,200);
    assert.equal((await call(`/evidence/${evidenceId}/lifecycle`,"POST",{action:"delete",reason:"Must remain held"},reviewer,"admin")).status,409);
    assert.equal((await call(`/evidence/${evidenceId}/resolve`,"POST",{decision:"dismissed",note:"Synthetic example; no real misconduct or legal finding"},reviewer,"admin")).status,200);
    assert.equal((await call(`/evidence/${evidenceId}/lifecycle`,"POST",{action:"release",reason:"Synthetic test complete"},reviewer,"admin")).status,200);
    assert.equal((await call(`/evidence/${evidenceId}/lifecycle`,"POST",{action:"delete",reason:"Delete synthetic content"},reviewer,"admin")).status,200);
    assert.equal((await sessionPool.query("SELECT evidence FROM communications_review_evidence WHERE id=$1",[evidenceId])).rows[0].evidence && Object.keys((await sessionPool.query("SELECT evidence FROM communications_review_evidence WHERE id=$1",[evidenceId])).rows[0].evidence).length,0);
    // A native customer without brand/org mapping still gets personal defaults.
    await sessionPool.query("UPDATE plans SET brand_id=NULL,communications_routing=NULL WHERE id=$1",[planId]);
    const personal = await readCommunications(subscriber,subscriptionId,line);
    assert.equal(personal.scope.brandId,null);
    assert.equal(personal.reviewAvailable,false);
    assert.equal(personal.revision,0);
    assert.deepEqual(personal.requested,defaultCommunicationsPolicy());
    assert.equal(personal.requested.enabled,true);
    const preference=defaultCommunicationsPolicy();
    preference.enabled=false;
    preference.voice.forwarding.busy="+12025550125";
    for(const role of ["user","tester","agent"]){
      assert.equal((await call("/scopes","GET",undefined,subscriber,role)).body.scopes.length,1);
      assert.equal((await call(`?subscriptionId=${subscriptionId}&lineId=${line}`,"GET",undefined,subscriber,role)).status,200);
    }
    assert.equal((await call("/save","POST",{...scope,expectedRevision:0,policy:preference,submit:false})).status,200);
    const restored=await readCommunications(subscriber,subscriptionId,line);
    assert.equal(restored.requested.enabled,false,"A saved opt-out must survive the default-on policy");
    assert.equal(restored.requested.voice.forwarding.busy,preference.voice.forwarding.busy);
    assert.equal(restored.revision,1);
    assert.equal(restored.history.length,1);
    assert.equal(restored.resolved.networkActive,false);
    assert.equal((await call("/save","POST",{...scope,expectedRevision:1,policy:preference,submit:true})).status,409);
    assert.equal((await call("/save","POST",{...scope,expectedRevision:0,policy:preference,submit:false})).status,409);
    assert.equal((await call(`?subscriptionId=${subscriptionId}&lineId=${line}`,"GET",undefined,other)).status,404);
    await transactionDb.execute(sql`DELETE FROM notifications WHERE user_id IN (${owner},${subscriber},${other},${reviewer},${wrongReviewer})`);
  } finally {
    server.close(); server.closeAllConnections();
    replacements.forEach(method=>method.mock.restore());
    await isolated.end();
    await originalQuery(`DROP SCHEMA ${isolatedSchema} CASCADE`);
  }
});
