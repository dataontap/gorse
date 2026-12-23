import {useState} from 'react';
import {useAuth,useClerk} from '@clerk/react';
import {useSignIn,useSignUp} from '@clerk/react/legacy';

export function Claim({order}:{order:string}){
  const {isSignedIn,isLoaded}=useAuth(), {signOut}=useClerk();
  const login=useSignIn(),join=useSignUp();
  const [stage,setStage]=useState<'email'|'new'|'existing'|'second'|'done'>('email');
  const [busy,setBusy]=useState(false),[note,setNote]=useState('');
  async function submit(form:HTMLFormElement){
    if(!login.isLoaded||!join.isLoaded||busy)return;
    setBusy(true);setNote('');
    try{
      if(isSignedIn){
        const response=await fetch('/api/dot/claim-esim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({order_id:order,confirm:true})});
        if(!response.ok)throw Error();
        setStage('done');return;
      }
      const data=new FormData(form);
      if(stage==='email'){
        const email=String(data.get('email')).trim();
        let attempt;
        try{attempt=await login.signIn.create({identifier:email})}
        catch(error){
          if((error as any).errors?.[0]?.code!=='form_identifier_not_found')throw error;
          const signup=await join.signUp.create({emailAddress:email});
          await signup.prepareEmailAddressVerification({strategy:'email_code'});
          setStage('new');return;
        }
        const factor=attempt.supportedFirstFactors?.find(f=>f.strategy==='email_code');
        if(factor?.strategy!=='email_code')throw Error();
        await attempt.prepareFirstFactor({strategy:'email_code',emailAddressId:factor.emailAddressId});
        setStage('existing');return;
      }
      const code=String(data.get('code')).trim();
      if(stage==='new'){
        const account=await join.signUp.attemptEmailAddressVerification({code});
        if(account.status!=='complete')throw Error();
        await join.setActive({session:account.createdSessionId});return;
      }
      const account=stage==='second'?await login.signIn.attemptSecondFactor({strategy:'email_code',code}):await login.signIn.attemptFirstFactor({strategy:'email_code',code});
      if(account.status==='needs_second_factor'||account.status==='needs_client_trust'){
        const factor=account.supportedSecondFactors?.find(f=>f.strategy==='email_code');
        if(factor?.strategy!=='email_code')throw Error();
        await account.prepareSecondFactor({strategy:'email_code',emailAddressId:factor.emailAddressId});setStage('second');return;
      }
      if(account.status!=='complete')throw Error();
      await login.setActive({session:account.createdSessionId});
    }catch{setNote('We couldn’t verify this request. Check the delivery address and order reference, or contact support@dotmobile.app. Do not pay again.')}
    finally{setBusy(false)}
  }
  return <main style={{maxWidth:460,margin:'auto',padding:'10vh 24px',overflowWrap:'anywhere'}}>
    <img src="/logo.svg" alt="Dot" width="72"/><h1 style={{color:'#fff478',marginTop:24}}>Claim your Dot eSIM</h1>
    <p>Order {order}</p>
    {stage==='done'?<><p>Order claimed. You can now sign in to Dot in ChatGPT to check delivery or request a new link.</p><a className="signin-link" href="/me/billing">View DOTM rewards</a></>:
    <form key={stage} onSubmit={e=>{e.preventDefault();void submit(e.currentTarget)}}>
      {isSignedIn?<p>Link this order and eligible DOTM rewards to your signed-in account? Its verified email must match the delivery address.</p>:stage==='email'?<>
        <p>Sign in or create a Dot account with an email code. This is optional. Your eSIM will arrive without an account.</p>
        <label htmlFor="delivery">Delivery email, including any + alias</label><input className="form-control" type="email" name="email" id="delivery" autoComplete="email" required/><div id="clerk-captcha"/></>:
        <><label htmlFor="code">Enter the code sent to your email</label><input id="code" className="form-control" name="code" autoComplete="one-time-code" inputMode="numeric" required/></>}
      <p role="status">{note}</p><button className="btn btn-primary" disabled={busy||!isLoaded||!login.isLoaded||!join.isLoaded}>{isSignedIn?'Claim this order':stage==='email'?'Email me a code':'Verify email'}</button>
      {(isSignedIn||stage!=='email')&&<button type="button" className="btn signin-link" disabled={busy} onClick={()=>isSignedIn?void signOut({redirectUrl:location.href}):setStage('email')}>Use another email</button>}
    </form>}
  </main>;
}
