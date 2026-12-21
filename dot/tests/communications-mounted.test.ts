import test, { after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { defaultCommunicationsPolicy, planCommunicationsSchema, resolveCommunications, capabilityInventory } from "../shared/communications-policy";

const dom=new JSDOM("<!doctype html><html><body></body></html>",{url:"http://localhost/me/advanced-routing"});
Object.assign(globalThis,{
  window:dom.window,document:dom.window.document,navigator:dom.window.navigator,
  location:dom.window.location,history:dom.window.history,
  addEventListener:dom.window.addEventListener.bind(dom.window),removeEventListener:dom.window.removeEventListener.bind(dom.window),
  HTMLElement:dom.window.HTMLElement,Element:dom.window.Element,Node:dom.window.Node,DocumentFragment:dom.window.DocumentFragment,
  Event:dom.window.Event,MouseEvent:dom.window.MouseEvent,IS_REACT_ACT_ENVIRONMENT:true,
  getComputedStyle:dom.window.getComputedStyle.bind(dom.window),
  ResizeObserver:class{observe(){}unobserve(){}disconnect(){}},
});
const React=await import("react");(globalThis as any).React=React;
const {act}=React;
const {createRoot}=await import("react-dom/client");
const {QueryClient,QueryClientProvider}=await import("@tanstack/react-query");
const {default:Settings,CommunicationsReviewPanel}=await import("../client/src/components/communications/communications-settings");
const originalFetch=globalThis.fetch;
const scope={subscriptionId:123,lineId:"synthetic-mounted-line",brandId:"brand-one",environment:"staging"};
const plan=planCommunicationsSchema.parse({editable:["voice","sms"],entitlements:["voice","sms"]});
const policy=defaultCommunicationsPolicy();policy.enabled=true;policy.voice.forwarding.busy="+12025550123";
const state=()=>({
  scope,plan,requested:structuredClone(policy),revision:1,state:"draft",pendingPlanId:null,approved:null,verified:null,
  resolved:resolveCommunications(plan,policy,[]),capabilities:capabilityInventory(scope),history:[],
});
type Snapshot=ReturnType<typeof state>;

async function mount(store:Snapshot,handler?:(body:any)=>Response, reviewPage=false){
  const calls:any[]=[];
  globalThis.fetch=async(url:any,init?:RequestInit)=>{
    const path=String(url);
    if(path.includes("review-queue")||path.includes("evidence-queue"))return Response.json({message:"Organizational compliance reviewer assignment required"},{status:403});
    if(path.endsWith("/scopes"))return Response.json({scopes:[scope]});
    if(path.endsWith("/save")){
      const body=JSON.parse(String(init?.body));calls.push(body);
      if(handler)return handler(body);
      Object.assign(store,{requested:body.policy,revision:store.revision+1,state:body.submit?"pending_review":"draft"});
      return Response.json(store);
    }
    if(path.includes("/communications?"))return Response.json(store);
    if(path==="/api/auth/user")return Response.json({id:"mounted-subscriber",role:"user"});
    throw new Error(`Unexpected test request ${path}`);
  };
  const qc=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity},mutations:{retry:false}}});
  qc.setQueryData(["/api/auth/user"],{id:"mounted-subscriber",role:"user"});
  const container=document.createElement("div");document.body.append(container);
  const root=createRoot(container);
  const settle=async()=>{for(let i=0;i<4;i++)await act(async()=>{await new Promise(resolve=>setTimeout(resolve,15));});};
  await act(async()=>root.render(React.createElement(QueryClientProvider,{client:qc},React.createElement(reviewPage?CommunicationsReviewPanel:Settings))));
  await settle();
  return {
    container,qc,calls,settle,
    async busy(value:string){
      const input=Array.from(container.querySelectorAll("label")).find(n=>n.textContent==="Busy forwarding")?.parentElement?.querySelector("input");
      assert.ok(input,"Busy forwarding input renders requested profile");
      await act(async()=>{
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,"value")!.set!.call(input,value);
        input.dispatchEvent(new dom.window.Event("input",{bubbles:true}));input.dispatchEvent(new dom.window.Event("change",{bubbles:true}));
      });
    },
    async click(text:string){
      const button=Array.from(container.querySelectorAll("button")).find(n=>n.textContent===text)!;
      assert.ok(button,`Missing button ${text}`);assert.equal(button.disabled,false,`${text} unexpectedly disabled`);
      await act(async()=>button.click());await settle();
    },
    async dispose(){await act(async()=>root.unmount());qc.clear();container.remove();},
  };
}

test("mounted settings restore server-requested values in independent sessions and save the exact revision/scope",async()=>{
  const store=state();let view=await mount(store);
  try{
    assert.match(view.container.textContent??"",/Not verified active/);
    await view.busy("+12025550124");
    await view.click("Save requested settings");
    assert.equal(view.calls[0].subscriptionId,scope.subscriptionId);assert.equal(view.calls[0].lineId,scope.lineId);
    assert.equal(view.calls[0].expectedRevision,1);assert.equal(view.calls[0].submit,false);
    assert.equal(store.requested.voice.forwarding.busy,"+12025550124");
    assert.match(view.container.textContent??"",/Settings saved to your profile/);
  }finally{await view.dispose();}
  // Unmount and clear auth/query/browser state, as a sign-out or another device.
  view=await mount(store);
  try{
    assert.ok(Array.from(view.container.querySelectorAll("input")).some(n=>n.value==="+12025550124"));
    assert.match(view.container.textContent??"",/No unsaved policy edits/);
    assert.match(view.container.textContent??"",/not network|Unverified|unverified/i);
  }finally{await view.dispose();}
});

test("failed saves retain edits without reporting success; stale revision requires explicit reload",async()=>{
  const store=state();
  const view=await mount(store,()=>Response.json({message:"Version conflict: reload latest revision"},{status:409}));
  try{
    await view.busy("+12025550124");await view.click("Submit for review");
    assert.match(view.container.textContent??"",/Version conflict/);assert.doesNotMatch(view.container.textContent??"",/Request submitted for review\./);
    assert.equal(store.revision,1);assert.ok(Array.from(view.container.querySelectorAll("input")).some(n=>n.value==="+12025550124"));
    const newer={...store,revision:5,requested:{...store.requested,voice:{...store.requested.voice,forwarding:{...store.requested.voice.forwarding,busy:"+12025550125"}}}};
    await act(async()=>view.qc.setQueryData(["communications-state","mounted-subscriber","user",scope.subscriptionId,scope.lineId],newer));
    assert.ok(Array.from(view.container.querySelectorAll("input")).some(n=>n.value==="+12025550124"),"Background refresh must not replace dirty edits");
    await view.click("Submit for review");
    assert.equal(view.calls[1].expectedRevision,1,"Dirty draft cannot silently adopt newer revision");
  }finally{await view.dispose();}
});

test("authorization failures hide stale profile values and requested plan locks remain visible",async()=>{
  const store=state();store.plan=planCommunicationsSchema.parse({editable:[]});
  const view=await mount(store);
  try{
    const destination=Array.from(view.container.querySelectorAll("input")).find(n=>n.value==="+12025550123")!;
    assert.ok(destination);assert.ok(destination.closest("fieldset")?.disabled,"Inherited field controls are locked, not editable");
    const stateKey=["communications-state","mounted-subscriber","user",scope.subscriptionId,scope.lineId];
    view.qc.setQueryDefaults(stateKey,{queryFn:async()=>{throw new Error("Access revoked");},retry:false});
    await act(async()=>{await view.qc.invalidateQueries({queryKey:stateKey});});await view.settle();
    // The component supplies its own request; simulate the revoked API next.
    globalThis.fetch=async()=>Response.json({message:"Access revoked"},{status:403});
    await act(async()=>{await view.qc.invalidateQueries({queryKey:stateKey});});await view.settle();
    assert.match(view.container.textContent??"",/Access revoked/);
    assert.equal(Array.from(view.container.querySelectorAll("input")).some(n=>n.value==="+12025550123"),false);
  }finally{await view.dispose();}
});

test("review workspace loads editable personal defaults and restores saved profile settings",async()=>{
  const store=Object.assign(state(),{requested:defaultCommunicationsPolicy(),revision:0,reviewAvailable:false});
  let view=await mount(store,undefined,true);
  try{
    assert.equal(view.container.querySelector('[role="switch"]')?.getAttribute("aria-checked"),"true");
    const busy=Array.from(view.container.querySelectorAll("label")).find(n=>n.textContent==="Busy forwarding")?.parentElement?.querySelector("input");
    assert.ok(busy,"review workspace must not hide the personal editor");
    assert.equal(busy.value,"");
    assert.doesNotMatch(view.container.textContent??"",/Submit for review/);
    await view.busy("+12025550126");
    await view.click("Save requested settings");
    assert.equal(view.calls[0].submit,false);
    assert.match(view.container.textContent??"",/saved to your profile/);
  }finally{await view.dispose();}
  view=await mount(store,undefined,true);
  try{assert.ok(Array.from(view.container.querySelectorAll("input")).some(n=>n.value==="+12025550126"));}
  finally{await view.dispose();}
});

after(()=>{globalThis.fetch=originalFetch;dom.window.close();});
