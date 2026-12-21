// Authenticated development UI check; routing APIs are synthetic intercepted
// fixtures. Native DB persistence is covered separately, not mocked as evidence.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { defaultCommunicationsPolicy, planCommunicationsSchema, resolveCommunications, capabilityInventory } from "../shared/communications-policy";

assert.notEqual(process.env.NODE_ENV,"production");
assert.notEqual(process.env.REPLIT_DEPLOYMENT,"1");
const base=process.env.COMMUNICATIONS_CHECK_BASE_URL ?? `https://${process.env.REPLIT_DEV_DOMAIN}`;
assert.ok(new URL(base).hostname.endsWith(".replit.dev"),"Use the development preview, never a published app");
const scope={subscriptionId:123,lineId:"synthetic-browser-fixture",brandId:"synthetic-brand",environment:"staging"};
const plan=planCommunicationsSchema.parse({editable:["voice","sms"],entitlements:["voice","sms"]});
const policy=defaultCommunicationsPolicy();policy.enabled=true;policy.voice.forwarding.busy="+12025550123";
let snapshot={scope,plan,requested:policy,revision:0,state:"draft",approved:null,verified:null,
  resolved:resolveCommunications(plan,policy,[]),capabilities:capabilityInventory(scope),history:[]};
let failSave=false;
let saveCalls=0;
const browser=await chromium.launch({executablePath:execFileSync("which",["chromium"],{encoding:"utf8"}).trim(),args:["--no-sandbox"]});
await mkdir("generated-artifacts/communications",{recursive:true});
try{
  const install=async(context:any)=>{
    await context.route("**/api/v1/me/communications**",async(route:any)=>{
      const req=route.request(),url=new URL(req.url());
      const json=(body:unknown,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
      if(url.pathname.endsWith("/scopes"))return json({scopes:[scope]});
      if(url.pathname.endsWith("review-queue")||url.pathname.endsWith("evidence-queue"))return json({message:"Synthetic fixture has no reviewer grant"},403);
      if(url.pathname.endsWith("/save")){
        saveCalls++;
        const body=req.postDataJSON();
        assert.equal(body.subscriptionId,scope.subscriptionId);assert.equal(body.lineId,scope.lineId);
        if(failSave)return json({message:"Synthetic save failure. No changes persisted."},500);
        assert.equal(body.expectedRevision,snapshot.revision);
        snapshot={...snapshot,requested:body.policy,revision:snapshot.revision+1,state:body.submit?"pending_review":"draft"};
        return json(snapshot);
      }
      return json(snapshot);
    });
    await context.route("**/api/v1/me/advanced-routing**",async(route:any)=>route.fulfill({
      contentType:"application/json",body:JSON.stringify(route.request().url().includes("scheduled-calls")?[]:{hasSubscription:true,config:null,voices:[]}),
    }));
  };
  const login=async(context:any,subscriber=true)=>{
    assert.equal((await context.request.post(`${base}/api/dev/test-login`,{data:{}})).status(),200);
    if(subscriber)assert.equal((await context.request.post(`${base}/api/auth/role-view`,{data:{role:"user"}})).status(),200);
  };
  const context=await browser.newContext({viewport:{width:1366,height:900}});
  await install(context);await login(context);
  // Real authenticated server perimeter, rejected before parent lookup or
  // any write. Page interception below does not stand in for this boundary.
  const combined=await context.request.post(`${base}/api/v1/me/plans/customize`,{data:{
    parentPlanId:"synthetic-nonexistent-parent",communicationsRouting:{},enableRoaming:true,
  }});
  assert.equal(combined.status(),409);assert.match((await combined.json()).message,/Nothing was saved/);
  const legacy=await context.request.post(`${base}/api/v1/me/plans/customize`,{data:{
    parentPlanId:"synthetic-nonexistent-parent",enableAdvancedCallRouting:true,
  }});
  assert.equal(legacy.status(),409);assert.match((await legacy.json()).message,/read-only/);
  const page=await context.newPage();await page.goto(`${base}/me/advanced-routing`);
  await page.locator('input[value="+12025550123"][placeholder="+12025550123"]').waitFor();
  await page.locator('input[value="+12025550123"][placeholder="+12025550123"]').fill("+12025550124");
  await page.getByRole("button",{name:"Save requested settings",exact:true}).click();
  await page.getByText("Requested policy saved.",{exact:true}).waitFor();
  assert.equal(snapshot.requested.voice.forwarding.busy,"+12025550124");
  await page.reload();await page.locator('input[value="+12025550124"][placeholder="+12025550123"]').waitFor();
  await page.screenshot({path:"generated-artifacts/communications/desktop.jpg"});
  failSave=true;await page.locator('input[value="+12025550124"][placeholder="+12025550123"]').fill("+12025550125");
  await page.getByRole("button",{name:"Save requested settings",exact:true}).click();
  await page.getByText(/Synthetic save failure/).waitFor();
  assert.equal(snapshot.requested.voice.forwarding.busy,"+12025550124");
  assert.equal(saveCalls,2);
  await context.request.post(`${base}/api/auth/logout`);
  await context.close();
  // New sign-in and browser session restore the mock server's saved values;
  // no frontend localStorage state or prior QueryClient survives.
  const mobile=await browser.newContext({viewport:{width:390,height:844}});
  await install(mobile);await login(mobile);
  const phone=await mobile.newPage();await phone.goto(`${base}/me/advanced-routing`);
  await phone.locator('input[value="+12025550124"][placeholder="+12025550123"]').waitFor();
  assert.ok(await phone.getByText("Not verified active",{exact:true}).isVisible());
  await phone.screenshot({path:"generated-artifacts/communications/mobile.jpg"});
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),"Mobile page overflows horizontally");
  await mobile.close();
  const owner=await browser.newContext({viewport:{width:1366,height:900}});
  await install(owner);await login(owner,false);
  const review=await owner.newPage();await review.goto(`${base}/communications-review`);
  await review.getByText("Organization communications governance",{exact:true}).waitFor();
  await review.screenshot({path:"generated-artifacts/communications/review.jpg"});
  await owner.close();
  console.log("PASS: authenticated desktop/mobile, refresh, sign-out/new session, exact-scope saves, failed save, and Owner governance access (synthetic browser fixtures; no carrier calls).");
}finally{await browser.close();}
