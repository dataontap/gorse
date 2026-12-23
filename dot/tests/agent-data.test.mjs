// Run from dot with node --test tests/agent-data.test.mjs. No external services.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import React, {act} from 'react';

const path='/checkout?plan=global-payg';
const dom=new JSDOM('<div id="root"></div>',{url:'https://preview.example.test'+path,pretendToBeVisual:true});
const {window}=dom;
for(const key of ['window','document','navigator','HTMLElement','Node','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','localStorage','FormData','CustomEvent'])
  Object.defineProperty(globalThis,key,{value:window[key],configurable:true});
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {createRoot}=await import('react-dom/client');
const root=createRoot(document.getElementById('root'));
const render=(Component,props={})=>act(async()=>root.render(React.createElement(Component,props)));
const click=element=>act(async()=>element.click());
const find=id=>document.querySelector(`[data-testid="${id}"]`);
let copied='';
navigator.clipboard={writeText:async text=>{copied=text}};

// Keep the actual tabs, clipboard, route guard, email form and checkout. Stub
// the surrounding portal and identity provider at the module boundary.
async function load(entry,browser=window){
  const mocks={
    '@/components/SubscriberLayout':'export const SubscriberLayout=({children})=>children',
    '@/components/AuthBridge':'export const LinkingIndicator=()=>null,useAuthBridgeLinkState=()=>({})',
    '@tanstack/react-query':'export const useQuery=()=>({data:globalThis.member})',
    'wouter':'export const useLocation=()=>["/checkout",()=>{}]',
    '@clerk/react':`export const ClerkProvider=({children})=>children,useUser=()=>({user:globalThis.member,isLoaded:true}),useAuth=()=>({isSignedIn:!!globalThis.member,isLoaded:true}),useClerk=()=>({}),useSignUp=()=>({signUp:{}}),useSignIn=()=>({signIn:{status:'complete',emailCode:{sendCode:async()=>({}),verifyCode:async()=>({})},finalize:async()=>{globalThis.member={id:1};return {}}}})`,
    '@clerk/react/legacy':'export const useSignIn=()=>({})',
    '../lib/clerk':'export const clerkPubKey="",clerkProxyUrl=""',
  };
  const {outputFiles}=await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},platform:'node',format:'cjs',jsx:'automatic',bundle:true,write:false,packages:'external',plugins:[{name:'fixtures',setup(b){
    b.onResolve({filter:/.*/},({path})=>{
      if(path in mocks||/\.css$|\?raw$/.test(path))return {path,namespace:'fixture'};
    });
    b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:mocks[path]??'export default ""'}));
  }}]});
  const mod={};
  new Function('module','require','window',outputFiles[0].text)(mod,createRequire(import.meta.url),browser);
  return mod.exports.default;
}

test('mobile and desktop: every tab copies the displayed guide and only the published data link',async()=>{
  const Guide=await load(`import Guide from '@/pages/me-agents';import {LanguageProvider} from '@/components/LanguageProvider';export default ()=> <LanguageProvider><Guide/></LanguageProvider>`);
  const rules={
    en:['ask where to start','Never start another eSIM checkout','don’t offer payment','may replace','Never call get_products or create_checkout','turn off Wi-Fi','restart'],
    fr:['demande-moi par où commencer','Ne lance jamais un nouvel achat','ne propose aucun paiement','peut remplacer','N’appelle ni get_products ni create_checkout','désactivez le Wi-Fi','redémarrez'],
    es:['pregúntame por dónde empezar','Nunca inicies otra compra','no propongas ningún pago','puede sustituir','No llames a get_products ni a create_checkout','desactiva el Wi-Fi','reinicia'],
  };
  for(const width of [375,1280])for(const lang of ['en','fr','es']){
    window.innerWidth=width;
    localStorage.setItem('portalLanguage',lang);
    await render(Guide,{key:lang+width});
    const steps=[...find('setup-steps').querySelectorAll('li > span')];
    assert.equal(steps.length,6);
    await click(document.querySelector('summary'));
    assert.equal(document.querySelector('details').open,true);
    await click(find('button-copy-apn'));
    assert.equal(copied,'internet.oxio.com');
    for(const id of ['muse','claude','grok','gemini','perplexity','instinct','other']){
      await act(async()=>find('tab-agent-'+id).dispatchEvent(new window.MouseEvent('mousedown',{bubbles:true})));
      copied='';await click(find('button-copy-instructions-'+id));
      assert.equal(copied,find('text-instructions-'+id).textContent);
      for(const term of ['https://gorse.dotmobile.app'+path,'https://gorse.dotmobile.app/mcp/esim','get_products','create_checkout','attempt_id','alias','Stripe','GLOBAL PAYG',lang==='fr'?'10 Go':'10 GB',lang==='fr'?'1 $ US':'US$1',lang==='fr'?'20 $ US':'US$20'])assert.ok(copied.includes(term),term);
      assert.doesNotMatch(copied,/\{\w+\}/);
      assert.equal(find('link-add-data').getAttribute('href'),'https://gorse.dotmobile.app'+path);
      assert.equal(copied.split(path).length,2);
      assert.ok(copied.includes(steps.map((step,i)=>`${i+1}. ${step.textContent}`).join('\n')));
      assert.ok(copied.includes(find('text-agents-title').nextElementSibling.textContent));
      for(const term of [...rules[lang],'QR','internet.oxio.com','iPhone:', 'Android:', 'support@dotmobile.app'])assert.ok(copied.includes(term),term);
    }
  }
});

test('signed-out email return and signed-in offer; no payment until explicit action',async()=>{
  const requests=[];
  let count=0;
  globalThis.fetch=async(url,options)=>{
    if(url==="/api/dot/payg/status")return {ok:true,json:async()=>({offer:null})};
    const {lineId}=JSON.parse(options.body);requests.push([url,lineId]);
    return {ok:true,json:async()=>!count?{state:'noLine'}:count===2&&!lineId?{state:'chooseLine',lines:[{id:'a',label:'First'},{id:'b',label:'Second'}]}:{state:'testPaid'}};
  };
  let login;
  const browser={location:{pathname:'/checkout',search:'?plan=global-payg',assign:url=>login=url},sessionStorage:window.sessionStorage};
  const Checkout=await load(`import {ProtectedRoute} from '@/components/ProtectedRoute';import Checkout from '@/dot/Checkout';export default ()=> <ProtectedRoute><Checkout/></ProtectedRoute>`,browser);
  await render(Checkout);
  assert.equal(login,'/login?next='+encodeURIComponent(path));
  let returned;
  globalThis.location={...new URL(login,window.location.href),pathname:'/login',search:login.slice(login.indexOf('?')),hash:'',replace:url=>returned=url};
  const Login=await load(`export {default} from '@/dot/Public'`);
  await render(Login);
  assert.match(document.body.textContent,/Sign in to add data/);
  const submit=()=>act(async()=>document.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})));
  document.querySelector('#email').value='test+line@example.test';
  await submit();assert.ok(document.querySelector('#code'));
  await submit();await render(Login);
  assert.equal(returned,path);
  for(count=0;count<=2;count++){
    await render(Checkout,{key:count});
    assert.match(document.body.textContent,/GLOBAL PAYG.*10 GB.*US\$20.*may replace/);
    assert.equal(requests.length,count);
    await click(document.querySelector('button'));
    assert.deepEqual(requests.at(-1),['/api/dot/payg/start',undefined]);
    if(!count){assert.match(document.body.textContent,/active Dot line.*not been charged/);assert.equal(document.querySelector('button'),null);continue}
    if(count===2){
      assert.match(document.body.textContent,/Which line.*FirstSecond/);
      await click(document.querySelectorAll('button')[1]);
      assert.deepEqual(requests.at(-1),['/api/dot/payg/start','b']);
    }
    assert.match(document.body.textContent,/Test payment confirmed/);
  }
  await act(async()=>root.unmount());dom.window.close();
});
