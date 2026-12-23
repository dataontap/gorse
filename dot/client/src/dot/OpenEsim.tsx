import {GLOBAL_PAYG_PATH} from '@shared/agent-links';
import {useEffect,useState} from 'react';
// Not the legacy hooks: only these can show Clerk's check for suspicious sign-ups.
import {useClerk,useSignIn,useSignUp,useUser} from '@clerk/react';

// Opened from the eSIM email and after payment. One email code signs in, or creates
// the sign-in on the first visit, then the app opens on the QR code.

// After #, so the address never reaches server logs.
const given=(new URLSearchParams(location.hash.slice(1)).get('email')||'').trim();
/** Accounts need a password. The customer never has to know this one: a code always works, and they can reset it. */
const unusedPassword=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('')+'aA!';
const codes=(error:unknown)=>[(error as any)?.code,...((error as any)?.errors||[]).map((e:any)=>e.code)];
type Stage='email'|'new'|'existing'|'second';

export function OpenEsim({addData=false}:{addData?:boolean}){
  const destination=addData?GLOBAL_PAYG_PATH:'/me/plans#esim-installation';
  const {user,isLoaded}=useUser(),{signOut}=useClerk();
  const {signIn}=useSignIn(),{signUp}=useSignUp();
  const [email,setEmail]=useState(given),[stage,setStage]=useState<Stage>('email');
  const [busy,setBusy]=useState(false),[note,setNote]=useState('');
  const current=user?.primaryEmailAddress?.emailAddress;
  const other=!!current&&!!given&&current.toLowerCase()!==given.toLowerCase();
  const ready=isLoaded&&!!signIn&&!!signUp;
  useEffect(()=>{if(user&&!other)location.replace(destination)},[user,other,destination]);

  const must=async(step:Promise<{error:unknown}>)=>{const {error}=await step;if(error)throw error};
  async function sendCode(){
    const emailAddress=email.trim(),{error}=await signIn.emailCode.sendCode({emailAddress});
    if(!error){setStage('existing');return}
    if(!codes(error).includes('form_identifier_not_found'))throw error;
    await must(signUp.password({emailAddress,password:unusedPassword()}));
    await must(signUp.verifications.sendEmailCode());
    setStage('new');
  }
  async function checkCode(code:string){
    if(stage==='new'){
      await must(signUp.verifications.verifyEmailCode({code}));
      if(signUp.status!=='complete')throw Error();
      await must(signUp.finalize());return;
    }
    await must(stage==='second'?signIn.mfa.verifyEmailCode({code}):signIn.emailCode.verifyCode({code}));
    if(signIn.status==='needs_second_factor'||signIn.status==='needs_client_trust'){
      await must(signIn.mfa.sendEmailCode());
      setStage('second');setNote('Enter the new code we just sent.');return;
    }
    if(signIn.status!=='complete')throw Error();
    await must(signIn.finalize());
  }
  async function run(action:()=>Promise<unknown>,problem:string){
    if(!ready||busy)return;
    setBusy(true);setNote('');
    try{await action()}catch(error){setNote((error as any).errors?.[0]?.longMessage||(error as any).longMessage||problem)}finally{setBusy(false)}
  }
  const link={background:'none',border:0,color:'#ccccff',padding:'12px 0'};
  return <main className="open-esim" style={{maxWidth:420,margin:'auto',padding:'10vh 24px',overflowWrap:'anywhere'}}>
    <img src="/logo.svg" alt="Dot" width="72"/>
    <h1 style={{color:'#fff478',margin:'24px 0 12px'}}>{addData?'Sign in to add data':'Open your eSIM'}</h1>
    {other?<>
      <p>You’re signed in as {current}. This eSIM was sent to {given}.</p>
      <button className="btn btn-primary w-100" disabled={busy} onClick={()=>void signOut({redirectUrl:location.href})}>Switch to {given}</button>
      <a className="signin-link d-block mt-3" href={destination}>Stay signed in as {current}</a>
    </>:user?<p role="status">Opening the app…</p>:<form key={stage} onSubmit={e=>{
      e.preventDefault();
      const code=String(new FormData(e.currentTarget).get('code')||'').trim();
      void run(()=>stage==='email'?sendCode():checkCode(code),stage==='email'?'We couldn’t send a code. Please try again, or contact support@dotmobile.app.':'Check the code and try again.');
    }}>
      {stage==='email'?<>
        {addData&&<p>GLOBAL PAYG · 10 GB for US$20. Use your Dot line’s email, including any + alias. Signing in won’t start payment.</p>}
        <p>We’ll email you a code. No password needed.</p>
        <label className="form-label" htmlFor="email">{addData?'Dot email':'Email used for your order'}</label>
        <input id="email" className="form-control" type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} required/>
        <div id="clerk-captcha"/>
      </>:<>
        <p>Enter the code we sent to {email}.</p>
        <label className="form-label" htmlFor="code">Code</label>
        <input id="code" className="form-control" name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required/>
      </>}
      <p role="status" className="mt-2 mb-2">{note}</p>
      <button className="btn btn-primary w-100" disabled={busy||!ready}>{stage==='email'?'Email me a code':addData?'View data offer':'Open my eSIM'}</button>
      {stage!=='email'&&<button type="button" style={link} disabled={busy} onClick={()=>{setNote('');setStage('email')}}>Send a new code or change email</button>}
    </form>}
  </main>;
}
