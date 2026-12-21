import {useEffect,useRef,useState} from 'react';
import {ClerkProvider,useAuth} from '@clerk/react';
import {useSignIn,useSignUp} from '@clerk/react/legacy';
import {clerkPubKey,clerkProxyUrl} from '../lib/clerk';
import {sanitizeReturnTo,stashReturnTo,stashInviteToken} from '../lib/auth-return';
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
function Entry(){
 const {isSignedIn}=useAuth();
 const signin=useSignIn(), register=useSignUp();
 const root=useRef<HTMLDivElement>(null);
 const [verify,setVerify]=useState(false);
 useEffect(()=>{
   if(isSignedIn) location.replace(home?'/home':target);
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
   let busy=false;
   async function run(action:()=>Promise<void>){
     if(busy)return;
     if(!signin.isLoaded||!register.isLoaded){show('Sign-in is still loading. Please try again.');return}
     busy=true;get('auth-error').style.display='none';
     try {await action()}catch(e){
       const error=e as {errors?:{longMessage?:string}[]};
       show(error.errors?.[0]?.longMessage || 'Unable to sign in. Please try again.');
     }finally{busy=false}
   }
   listen(form,'submit',e=>{e.preventDefault();void run(async()=>{
      if(!register.isLoaded||!signin.isLoaded)return;
      const email=value('email').trim(), password=value('password');
      if(joining){
        const attempt=await register.signUp.create({emailAddress:email,password});
        if(attempt.status==='complete')await register.setActive({session:attempt.createdSessionId});
        else {await attempt.prepareEmailAddressVerification({strategy:'email_code'});setVerify(true)}
      }else{
        const result=await signin.signIn.create({identifier:email,password});
        if(result.status==='complete')await signin.setActive({session:result.createdSessionId});
        else location.assign('/sign-in');
      }
   })});
   listen(get('google-signin'),'click',()=>void run(async()=>{
     const resource=joining?register.signUp:signin.signIn;
     await resource!.authenticateWithRedirect({strategy:'oauth_google',redirectUrl:joining?'/sign-up/sso-callback':'/sign-in/sso-callback',redirectUrlComplete:target});
   }));
   listen(get('send-magic-link-btn'),'click',()=>void run(async()=>{
     const attempt=await signin.signIn!.create({identifier:value('reset-email').trim()});
     const email=attempt.supportedFirstFactors?.find(f=>f.strategy==='email_link');
     if(email?.strategy!=='email_link'){location.assign('/sign-in');return}
     await attempt.prepareFirstFactor({strategy:'email_link',emailAddressId:email.emailAddressId,redirectUrl:location.origin+'/sign-in/verify'});
     get('reset-status').textContent='Check your email for a login link.';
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
 },[signin.isLoaded,register.isLoaded]);
 return <><div ref={root} hidden={verify} dangerouslySetInnerHTML={content}/>{verify&&<form className="container py-5" onSubmit={async e=>{
    e.preventDefault();const form=e.currentTarget;
    try {const attempt=await register.signUp!.attemptEmailAddressVerification({code:String(new FormData(form).get('code'))});
    if(attempt.status==='complete')await register.setActive!({session:attempt.createdSessionId});else location.assign('/sign-up');
    }catch{form.querySelector('output')!.textContent='Check your code and try again.'}
 }}><label>Enter the verification code sent to your email<input className="form-control" name="code" autoComplete="one-time-code" required/></label><button className="btn btn-primary">Verify email</button><output/></form>}</>;
}
export default function Public(){return <ClerkProvider publishableKey={clerkPubKey} proxyUrl={clerkProxyUrl} signInUrl="/sign-in" signUpUrl="/sign-up"><Entry/></ClerkProvider>}
