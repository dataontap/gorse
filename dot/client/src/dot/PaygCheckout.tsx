import {useEffect,useState} from 'react';
import {LoaderCircle} from 'lucide-react';
import {rewardAmount} from '@shared/rewards';

import {GLOBAL_PAYG_PATH as page} from '@shared/agent-links';
import {consumeStashedReturnTo,readStashedReturnTo} from '../lib/auth-return';
const messages:Record<string,string>={
  opening:'Opening secure checkout with Stripe…',
  cancel:'Checkout cancelled. You have not been charged.',
  confirming:'Checking your payment with Stripe…',
  testPaid:'Test payment confirmed. No real charge was made and no data was added.',
  paid:'Payment confirmed. Your data is waiting to be added to your line.',
  activating:'Payment confirmed. We’re adding data to your line…',
  issued:'Your data is ready to use.',
  noLine:'You need an active Dot line first. Install your eSIM, or get one, then come back. You have not been charged.',
  chooseLine:'Which line should get the data?',
  review:'We received your payment. Adding your data needs a manual check. Please contact support. Do not pay again.',
  delayed:'This is taking longer than usual. Check the status before trying to pay again.',
  error:'We couldn’t reach checkout. If you already paid, check your order status before trying again.',
};
export default function PaygCheckout(){
  useEffect(()=>{
    // The email form returned directly; don't replay this link on a later Home visit.
    if(readStashedReturnTo()===page)consumeStashedReturnTo();
  },[]);
  const result=new URLSearchParams(window.location.search).get('result');
  const [state,setState]=useState(result==='success'?'confirming':result==='cancel'?'cancel':'ready');
  const [expiry,setExpiry]=useState<string|null>(null);
  const [lines,setLines]=useState<{id:string;label:string}[]>([]);
  async function call(path:string,body?:object,signal?:AbortSignal){
    const r=await fetch('/api/dot/payg/'+path,{method:'POST',credentials:'include',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body??{})});
    if(!r.ok)throw Error();
    return r.json();
  }
  async function buy(lineId?:string){
    setState('opening');
    try{
      const data=await call('start',{lineId});
      if(data.url){window.location.assign(data.url);return}
      setLines(data.lines??[]);setState(data.state);
    }catch{setState('error')}
  }
  const waiting=['confirming','paid','activating'].includes(state);
  useEffect(()=>{
    if(!waiting)return;
    const controller=new AbortController();let timer:number;let polls=0;
    async function check(){
      try{
        // Asking Stripe again covers a late payment notification.
        const data=await call(polls%4?'status':'confirm',undefined,controller.signal);
        if(controller.signal.aborted)return;
        if(data.state==='issued' && data.expiresAt) setExpiry(data.expiresAt);
        const next=['open','none'].includes(data.state)?'confirming':data.state;
        if(!['confirming','paid','activating'].includes(next)){setState(next);return}
        if(++polls>20){setState('delayed');return}
        timer=window.setTimeout(()=>void check(),3500);
      }catch{if(!controller.signal.aborted)setState('error')}
    }
    void check();
    return ()=>{controller.abort();clearTimeout(timer)};
  },[waiting]);
  const button='block w-full rounded-md bg-[#509aff] px-5 py-3 text-center font-semibold text-white';
  return <main className="min-h-screen bg-[#222] text-white flex justify-center items-center px-5 py-12">
    <section className="w-full max-w-sm space-y-6">
      <img src="/logo.svg" width="72" height="72" alt="Dot"/>
      <h1 className="text-4xl font-semibold tracking-tight text-[#fff478]">GLOBAL PAYG</h1>
      <div className="flex flex-wrap justify-between gap-2 border-y border-white/20 py-4"><span>10 GB · Data only</span><strong>US$20.00</strong></div>
      {['ready','cancel'].includes(state)&&<div className="space-y-3 leading-7">
        <p><strong>Valid for 10 years</strong> (3,650 days) from activation or until you use all 10 GB, whichever comes first.</p>
        <p>One-time payment. No monthly renewal. Use your data in the USA, Canada, Mexico, Australia and the UAE.</p>
        <p>You also earn {rewardAmount(2000)} DOTM tokens.</p>
        <p className="text-sm text-white/70">If you still have GLOBAL PAYG data, buying again may replace what’s left.</p>
      </div>}
      {messages[state]&&<p role="status" className="leading-7">{(waiting||state==='opening')&&<LoaderCircle className="mr-2 inline animate-spin" size={18}/>}{messages[state]}</p>}
      {state==='issued' && expiry && <p>Valid until <strong>{new Date(expiry).toLocaleDateString('en-US',{dateStyle:'long'})}</strong> or until all data is used.</p>}
      {['ready','cancel'].includes(state)&&<button className={button} onClick={()=>void buy()}>Continue to payment</button>}
      {state==='chooseLine'&&lines.map(line=><button key={line.id} className={button} onClick={()=>void buy(line.id)}>{line.label}</button>)}
      {state==='noLine'&&<a className={button} href="/me/plans">Open My eSIM</a>}
      {['delayed','error'].includes(state)&&<a className={button} href={page+'&result=success'}>Check order status</a>}
      {state==='review'&&<a className={button} href="/support">Contact support</a>}
      {['issued','testPaid'].includes(state)&&<p>You earned {rewardAmount(2000)} DOTM tokens. They go to <a className="underline underline-offset-4" href="/me/billing">your Dot wallet</a>.</p>}
      <a className="block text-center underline underline-offset-4" href={['issued','testPaid'].includes(state)?'/me/billing':'/me/plans'}>{['issued','testPaid'].includes(state)?'View payment history':'Back to plans'}</a>
    </section>
  </main>;
}
