import {useEffect,useState} from 'react';
import {LoaderCircle} from 'lucide-react';
import {rewardAmount} from '@shared/rewards';
import PaygCheckout from './PaygCheckout';

const messages:Record<string,string>={
  start:'Opening secure checkout with Stripe…',
  cancel:'Checkout cancelled. You can resume your order whenever you’re ready.',
  confirming:'Checking your payment with Stripe…',
  testPaid:'Test payment confirmed. No real charge was made and no mobile line was activated.',
  paid:'Payment confirmed. Your eSIM is waiting for activation.',
  activating:'Payment confirmed. We’re setting up your eSIM…',
  issued:'Your eSIM is ready. Open My eSIM to see your installation details.',
  existing:'You already have a mobile account. Check your lines before purchasing.',
  emailConflict:'This email is already linked to another mobile account. You have not been charged. Please sign up with a different email or contact support.',
  review:'We received your payment. Activation needs a manual check. Please contact support. Do not pay again.',
  delayed:'Payment has not been confirmed yet. Check the status before trying to pay again.',
  error:'We couldn’t reach checkout. Please try again. If you already paid, check your order status.',
};
export default function DotCheckout(){
  return new URLSearchParams(window.location.search).get('plan')==='global-payg'?<PaygCheckout/>:<EsimCheckout/>;
}
function EsimCheckout(){
  const result=new URLSearchParams(window.location.search).get('result');
  const [action]=useState(result==='cancel'?'cancel':result==='success'?'confirm':'start');
  const [state,setState]=useState(action==='confirm'?'confirming':action);
  useEffect(()=>{
    if(action==='cancel')return;
    const controller=new AbortController();let timer:number;let polls=0;
    async function request(path:string){
      try{
        const r=await fetch('/api/dot/checkout/'+path,{method:'POST',credentials:'include',signal:controller.signal});
        if(!r.ok)throw Error();
        const data=await r.json();if(controller.signal.aborted)return;
        if(data.url){window.location.replace(data.url);return}
        const next=['open','none'].includes(data.state)?'confirming':data.state;
        setState(next);
        if(['confirming','paid','activating'].includes(next)){
          if(++polls>20){if(next==='confirming')setState('delayed');return}
          timer=window.setTimeout(()=>void request('status'),3500);
        }
      }catch{if(!controller.signal.aborted)setState('error')}
    }
    void request(action);
    return ()=>{controller.abort();clearTimeout(timer)};
  },[action]);
  const busy=['start','confirming','activating'].includes(state);
  const button='block rounded-md bg-[#509aff] px-5 py-3 text-center font-semibold text-white';
  return <main className="min-h-screen bg-[#222] text-white flex justify-center items-center px-5 py-12">
    <section className="w-full max-w-sm space-y-6">
      <img src="/logo.svg" width="72" height="72" alt="Dot"/>
      <h1 className="text-4xl font-semibold tracking-tight text-[#fff478]">Dot no-expiry eSIM</h1>
      <div className="flex flex-wrap justify-between gap-2 border-y border-white/20 py-4"><span>One-time payment</span><strong>US$1.00</strong></div>
      <p role="status" className="leading-7">{busy&&<LoaderCircle className="mr-2 inline animate-spin" size={18}/>}{messages[state]}</p>
      {state==='cancel'&&<a className={button} href="/checkout">Resume checkout</a>}
      {state==='error'&&<a className={button} href={action==='confirm'?'/checkout?result=success':'/checkout'}>Try again</a>}
      {['delayed','paid'].includes(state)&&<a className={button} href="/checkout?result=success">Check payment status</a>}
      {['review','emailConflict'].includes(state)&&<a className={button} href="/support">Contact support</a>}
      {['paid','activating','issued','testPaid'].includes(state)&&<p>You earned {rewardAmount(100)} DOTM tokens. They go to <a className="underline underline-offset-4" href="/me/billing">your Dot wallet</a>.</p>}
      <a className="block text-center underline underline-offset-4" href={['issued','existing'].includes(state)?'/me/plans':'/me'}>{['issued','existing'].includes(state)?'Open My eSIM':'Go to my account'}</a>
    </section>
  </main>;
}
