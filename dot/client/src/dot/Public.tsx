import {useEffect,useRef,useState} from 'react';
// Sign-up cannot use the legacy hook: only this one can show Clerk's check for suspicious sign-ups.
import {ClerkProvider,useAuth,useSignUp} from '@clerk/react';
import {useSignIn} from '@clerk/react/legacy';
import {GLOBAL_PAYG_PATH} from '@shared/agent-links';
import {OpenEsim} from './OpenEsim';
import {clerkPubKey,clerkProxyUrl} from '../lib/clerk';
import {sanitizeReturnTo,stashReturnTo,stashInviteToken} from '../lib/auth-return';
import {authMessage} from './auth-messages';
import landing from './index.html?raw';
import signup from './signup.html?raw';
import login from './login.html?raw';
import './signup.css';
import './login.css';
import './public.css';

const query = new URLSearchParams(location.search);
const home = location.pathname === '/';
const joining = location.pathname === '/signup' && query.get('mode') !== 'login';
const target = sanitizeReturnTo(query.get('next') || query.get('returnTo')) || '/home';
const firstVisit = !joining && !home;
const content = {__html:home?landing:joining?signup:login};
type Step={kind:'signup'|'first'|'second'|'reset'|'password';email:string};
type SignIn=NonNullable<ReturnType<typeof useSignIn>['signIn']>;
const failure=(e:unknown,fallback:string)=>(e as {errors?:{longMessage?:string}[]}).errors?.[0]?.longMessage||(e as {longMessage?:string}).longMessage||(e instanceof Problem?e.message:fallback);
class Problem extends Error {}
const must=async(step:Promise<{error:unknown}>)=>{const {error}=await step;if(error)throw error};
/** Email a sign-in code. A forgotten password can be replaced with the same code. */
async function emailCode(attempt:SignIn,forgot:boolean):Promise<Step['kind']>{
  const factors=attempt.supportedFirstFactors||[];
  const reset=forgot&&factors.find(f=>f.strategy==='reset_password_email_code');
  if(reset&&reset.strategy==='reset_password_email_code'){
    await attempt.prepareFirstFactor({strategy:'reset_password_email_code',emailAddressId:reset.emailAddressId});return 'reset';
  }
  const code=factors.find(f=>f.strategy==='email_code');
  if(code?.strategy!=='email_code')throw new Problem("We can't email a code to this account. Contact support@dotmobile.app.");
  await attempt.prepareFirstFactor({strategy:'email_code',emailAddressId:code.emailAddressId});return 'first';
}
async function emailSecondCode(attempt:SignIn):Promise<Step['kind']>{
  const code=attempt.supportedSecondFactors?.find(f=>f.strategy==='email_code');
  if(code?.strategy!=='email_code')throw new Problem('This account needs a sign-in check we do not support. Contact support@dotmobile.app.');
  await attempt.prepareSecondFactor({strategy:'email_code',emailAddressId:code.emailAddressId});return 'second';
}
function Entry(){
 const {isSignedIn}=useAuth();
 const signin=useSignIn(), {signUp}=useSignUp();
 const register=useRef(signUp);register.current=signUp;
 const root=useRef<HTMLDivElement>(null);
 const [step,setStep]=useState<Step|null>(null);
 const [note,setNote]=useState('');
 const [working,setWorking]=useState(false);
 /** Finish signing in, or ask for whatever Clerk still needs, without leaving this page. */
 async function advance(attempt:SignIn,email:string){
   if(attempt.status==='complete'){await signin.setActive!({session:attempt.createdSessionId});return}
   const kind=attempt.status==='needs_second_factor'||attempt.status==='needs_client_trust'?await emailSecondCode(attempt):
     attempt.status==='needs_new_password'?'password':attempt.status==='needs_first_factor'?await emailCode(attempt,false):null;
   if(!kind)throw new Problem('Unable to finish signing in. Please try again.');
   setNote('');setStep({kind,email});
 }
 useEffect(()=>{
   if(isSignedIn) location.replace(home?'/home':joining&&!query.has('invite')&&target==='/home'?'/checkout':target);
 },[isSignedIn]);
 useEffect(()=>{
   if(!root.current)return;
   if(home){
     for(const link of Array.from(root.current.querySelectorAll<HTMLAnchorElement>('.signup-btn,.signin-link'))){
       const url=new URL(link.href);
       if(target!='/home')url.searchParams.set('next',target);
       if(query.get('invite'))url.searchParams.set('invite',query.get('invite')!);
       link.href=url.href;
     }
     return;
   }
   const el=root.current;
   const get=(id:string)=>el.querySelector<HTMLElement>('#'+id)!;
   const value=(id:string)=>(get(id) as HTMLInputElement).value;
   const abort=new AbortController();
   const listen=(element:HTMLElement|null,event:string,handler:(e:Event)=>void)=>element?.addEventListener(event,handler,{signal:abort.signal});
   const form=el.querySelector('form')!;
   const show=(msg:string)=>{
     (get('error-message')||get('auth-error')).textContent=msg;
     get('auth-error').style.display='block';
     if(firstVisit) get("error-message").append(" If you previously used Firebase, please sign up again for a new Dot account.");
     if(!joining){get('forgot-password-section').style.display='block';(get('reset-email') as HTMLInputElement).value=value('email')}
   };
   const invite=query.get('invite'); if(invite)stashInviteToken(invite);
   if(target!='/home')stashReturnTo(target);
   el.querySelectorAll<HTMLAnchorElement>('.signin-link').forEach(a=>{const url=new URL(a.href);if(target!='/home')url.searchParams.set('next',target);if(invite)url.searchParams.set('invite',invite);a.href=url.href});
   const reason=query.get('error');
   if(reason){(get('error-message')||get('auth-error')).textContent=authMessage(reason);get('auth-error').style.display='block'}
   if(invite)void fetch('/api/invites/validate/'+encodeURIComponent(invite),{signal:abort.signal}).then(async response=>{
     const found=response.ok?await response.json():null, notice=document.createElement('p');
     notice.className='text-center';notice.setAttribute('role','status');
     notice.textContent=found?`You're invited to Dot${found.brandName?` (${found.brandName})`:''}. Use the email address that was invited: ${found.emailMasked}.`:
       response.status>=500?'':'This invitation is no longer valid. Ask a Dot admin for a new one.';
     el.querySelector('.invite-notice')?.remove();notice.classList.add('invite-notice');form.before(notice);
   }).catch(()=>undefined);
   let busy=false;
   async function run(action:()=>Promise<void>){
     if(busy)return;
     if(!signin.isLoaded||!register.current){show('Sign-in is still loading. Please try again.');return}
     busy=true;get('auth-error').style.display='none';
     try {await action()}catch(e){
       show(failure(e,'Unable to sign in. Please try again.'));
     }finally{busy=false}
   }
   listen(form,'submit',e=>{e.preventDefault();void run(async()=>{
      if(!signin.isLoaded)return;
      const email=value('email').trim(), password=value('password');
      if(joining){
        await must(register.current.password({emailAddress:email,password}));
        if(register.current.status==='complete')await must(register.current.finalize());
        else {await must(register.current.verifications.sendEmailCode());setNote('');setStep({kind:'signup',email})}
      }else{
        await advance(await signin.signIn.create({identifier:email,password}),email);
      }
   })});
   listen(get('send-magic-link-btn'),'click',()=>void run(async()=>{
     const email=value('reset-email').trim();
     const kind=await emailCode(await signin.signIn!.create({identifier:email}),true);
     setNote('');setStep({kind,email});
   }));
   listen(get('imei'),'input',()=>{(get('checkCompatibilityBtn') as HTMLButtonElement).disabled=!/^\d{15}$/.test(value('imei'))});
   listen(el.querySelector('.dialer-pill'),'click',()=>location.assign('tel:*%2306%23'));
   listen(get('checkCompatibilityBtn'),'click',async()=>{
     const result=get('compatibilityResult');result.style.display='block';result.textContent='Checking device compatibility...';
     try{
       const response=await fetch('/api/imei-compatibility',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({imei:value('imei')}),signal:abort.signal});
       const data=await response.json();if(!response.ok||!data.success)throw Error();
       result.textContent=data.compatible?'Your device is compatible with the Dot network!':'Your device may have limited compatibility. Contact support for assistance.';
     }catch{result.textContent='Unable to verify device compatibility. You can still proceed with signup.'}
   });
   return ()=>abort.abort();
 },[signin.isLoaded]);
 async function confirm(form:HTMLFormElement){
   if(!step||working)return;
   const data=new FormData(form), code=String(data.get('code')||'').trim(), password=String(data.get('password')||'');
   setWorking(true);setNote('');
   try{
     if(step.kind==='signup'){
       await must(register.current.verifications.verifyEmailCode({code}));
       if(register.current.status!=='complete')throw new Problem('Unable to finish signing up. Contact support@dotmobile.app.');
       await must(register.current.finalize());return;
     }
     const attempt=signin.signIn!;
     await advance(step.kind==='second'?await attempt.attemptSecondFactor({strategy:'email_code',code}):
       step.kind==='password'?await attempt.resetPassword({password}):
       step.kind==='reset'?await attempt.attemptFirstFactor({strategy:'reset_password_email_code',code,password}):
       await attempt.attemptFirstFactor({strategy:'email_code',code}),step.email);
   }catch(e){setNote(failure(e,'Check your code and try again.'))}finally{setWorking(false)}
 }
 async function resend(){
   if(!step||working)return;
   setWorking(true);setNote('');
   try{
     if(step.kind==='signup')await must(register.current.verifications.sendEmailCode());
     else if(step.kind==='second')await emailSecondCode(signin.signIn!);
     else await emailCode(signin.signIn!,step.kind==='reset');
     setNote('We sent a new code.');
   }catch(e){setNote(failure(e,'Unable to send a new code. Please try again.'))}finally{setWorking(false)}
 }
 return <><div ref={root} hidden={!!step} dangerouslySetInnerHTML={content}/>{step&&<div className="container-fluid d-flex align-items-center justify-content-center min-vh-100"><div className="col-md-6 col-lg-5">
   <form key={step.kind} id="verify-form" className="card signup-card" style={{background:'rgba(255,255,255,.15)',border:'1px solid rgba(255,255,255,.2)'}} onSubmit={e=>{e.preventDefault();void confirm(e.currentTarget)}}><div className="card-body">
     <h2 className="text-center mb-4">{step.kind==='password'?'Choose a new password':'Check your email'}</h2>
     {step.kind!=='password'&&<><p>Enter the code we sent to {step.email}.</p>
       <div className="mb-3"><label className="form-label" htmlFor="code">Code</label><input id="code" className="form-control" name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required/></div></>}
     {(step.kind==='reset'||step.kind==='password')&&<div className="mb-3"><label className="form-label" htmlFor="new-password">New password</label><input id="new-password" className="form-control" type="password" name="password" autoComplete="new-password" required/></div>}
     <p role="status">{note}</p>
     <div className="d-grid d-flex justify-content-center"><button className="btn btn-primary btn-lg" disabled={working}>{step.kind==='signup'?'Verify email':step.kind==='reset'||step.kind==='password'?'Save and log in':'Log In'}</button></div>
     <div className="mt-4 text-center">{step.kind!=='password'&&<button type="button" className="btn btn-link signin-link" disabled={working} onClick={()=>void resend()}>Send a new code</button>}
       <button type="button" className="btn btn-link signin-link" disabled={working} onClick={()=>setStep(null)}>Back</button></div>
   </div></form></div></div>}</>;
}
export default function Public(){return <ClerkProvider publishableKey={clerkPubKey} proxyUrl={clerkProxyUrl} signInUrl="/login" signUpUrl="/signup">{location.pathname==='/login'&&(query.has('esim')||target===GLOBAL_PAYG_PATH)?<OpenEsim addData={target===GLOBAL_PAYG_PATH&&!query.has('esim')}/>:<Entry/>}</ClerkProvider>}
