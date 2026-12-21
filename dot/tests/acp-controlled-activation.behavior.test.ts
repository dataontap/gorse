import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { orchestrateControlledActivation, GENERIC_INVITATION, CONTROLLED_MANAGE_URL, CONTROLLED_SUCCESS_MESSAGE, type OrchestrationDeps } from "../server/acp-activation-orchestrator";

const input = (x: any = {}) => ({ permissions: ["line:activate"], requestKey: "r1", payloadHash: "h1", email: "a@b.test", profileId: "p1", ...x });
class Fake implements OrchestrationDeps {
  calls = { checkout: 0, subscription: 0, provision: 0 }; audits: any[] = []; finals: any[] = [];
  keys = new Map<string,string>(); used = 0; cap = 1; fail: "return"|"throw"|null = null;
  accountResult: any = { eligible: true, userId: "private-user" };
  profileResult: any = { eligible: true, plan: { privatePlan: true } };
  async claim(i: any) {
    const p=this.keys.get(i.requestKey); if(p) return p===i.payloadHash ? {kind:"completed"} as const : {kind:"conflict"} as const;
    if(this.used>=this.cap)return {kind:"throttled"} as const;
    this.used++;this.keys.set(i.requestKey,i.payloadHash);return {kind:"new",id:`q${this.used}`} as const;
  }
  async policy(){return {allowed:true}} async capAllowed(){return this.used<=this.cap}
  async subscriber(){return this.accountResult} async eligibleProfile(){return this.profileResult}
  async checkout(){this.calls.checkout++;return {hidden:"checkout"}} async subscription(){this.calls.subscription++;return {hidden:"sub"}}
  async provision(){this.calls.provision++;if(this.fail==="throw")throw Error("credential=secret");return {ok:this.fail!=="return"}}
  async finalize(...x:any[]){this.finals.push(x)} async audit(...x:any[]){this.audits.push(x)}
}
const sensitive=(v:any)=>{const s=JSON.stringify(v).toLowerCase();for(const x of ["private-user","privateplan","credential=secret","checkoutid","subscriptionid","iccid"])assert.equal(s.includes(x),false)};

describe("production controlled activation orchestrator",()=>{
  it("is the function invoked by production inside the advisory-lock wrapper",()=>{const src=readFileSync(resolve(import.meta.dirname,"../server/acp-activation.ts"),"utf8");const locked=src.slice(src.indexOf("async function activateForAcpLocked"),src.indexOf("export async function listActivationAudits"));assert.match(locked,/return orchestrateControlledActivation\(/);assert.match(src,/pg_advisory_lock/)}); 
  it("success is safe and calls canonical stages once",async()=>{const f=new Fake(),r=await orchestrateControlledActivation(input(),f);assert.deepEqual(r,{status:200,body:{success:true,status:"completed",message:CONTROLLED_SUCCESS_MESSAGE,manageUrl:CONTROLLED_MANAGE_URL}});assert.deepEqual(f.calls,{checkout:1,subscription:1,provision:1});sensitive([r,f.audits])});
  it("replays same payload and conflicts changed payload without calls",async()=>{const f=new Fake();await orchestrateControlledActivation(input(),f);assert.equal((await orchestrateControlledActivation(input(),f)).status,200);assert.equal((await orchestrateControlledActivation(input({payloadHash:"h2"}),f)).status,409);assert.equal(f.calls.provision,1)});
  it("requires exact permission",async()=>{for(const permissions of [["read"],["order"],["*"]]){const f=new Fake();assert.equal((await orchestrateControlledActivation(input({permissions}),f)).status,403);assert.equal(f.calls.checkout,0)}});
  it("all production account-ineligible results are identical",async()=>{for(const shape of ["missing","ambiguous","disabled","unlinked","stale_env","wrong_org"]){const f=new Fake();f.accountResult={eligible:false,shape};const r=await orchestrateControlledActivation(input(),f);assert.deepEqual(r.body,GENERIC_INVITATION);assert.equal(f.calls.checkout,0)}});
  it("denies every eligible-profile adapter failure before commerce",async()=>{for(const reason of ["paid","ambiguous_plan","brand_mismatch","brand_unauthorized","live_config_mismatch"]){const f=new Fake();f.profileResult={eligible:false,reason};assert.equal((await orchestrateControlledActivation(input(),f)).status,403);assert.equal(f.calls.provision,0)}});
  it("serialized claims cap concurrent calls",async()=>{const f=new Fake();const rs=await Promise.all([orchestrateControlledActivation(input(),f),orchestrateControlledActivation(input({requestKey:"r2"}),f)]);assert.deepEqual(rs.map(x=>x.status).sort(),[200,429]);assert.equal(f.calls.provision,1)});
  it("redacts provision false and thrown failures and records outcomes",async()=>{for(const fail of ["return","throw"] as const){const f=new Fake();f.fail=fail;const r=await orchestrateControlledActivation(input(),f);assert.equal(r.status,502);assert.equal(f.finals[0][1],"upstream_failure");assert.equal(f.audits[0][0],"upstream_failure");sensitive([r,f.audits])}});
});