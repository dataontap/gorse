import {it} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {portalRolloutReady} from '../server/portal-rollout';
import {subscriberUsageHandler} from '../server/subscriber-usage-handler';

it('recognizes missing schema or incomplete bindings without touching legacy data',async()=>{
  for(const [installed,initialized] of [[false,false],[true,false],[true,true]]){
    const responses=[{installed},{initialized}];let n=0;
    assert.equal(await portalRolloutReady({query:(async()=>({rows:[responses[n++]]})) as any}),installed && initialized);
    assert.equal(n,installed?2:1);
  }
});
it('serves only saved self usage in preview, including a forced refresh',async()=>{
  const app=express();let syncCalls=0,reads=0;
  const deps={getUserSubscription:async(id:number)=>({userId:id===1?'self':'other'}),getUsageSummary:async()=>{reads++;return {totalRecords:3};},getUsageRemaining:async()=>{reads++;return {hasSavedUsage:true};},syncOxioUsageForSubscriber:async()=>{syncCalls++;throw Error('Unexpected carrier sync');}};
  app.use((req,_res,next)=>{Object.assign(req,{user:{id:'self',role:'owner'},session:{viewAsRole:'user'}});next();});
  app.get('/usage/:subscriptionId',subscriberUsageHandler(false,deps as any));
  app.get('/usage/:subscriptionId/remaining',subscriberUsageHandler(true,deps as any));
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
  try{for(const path of ['/usage/1','/usage/1/remaining','/usage/1?refresh=1','/usage/1/remaining?refresh=1','/usage/2?refresh=1']){
    const r=await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);assert.equal(r.status,path.includes('/2')?404:200);if(r.ok)assert.equal((await r.json()).refresh.status,'cached');
  }assert.equal(syncCalls,0);assert.equal(reads,4);}finally{server.closeAllConnections();server.close();}
});
