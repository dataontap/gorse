import {useEffect} from 'react';
import {ClerkProvider,OAuthConsent,useAuth} from '@clerk/react';
import {clerkPubKey,clerkProxyUrl} from '../lib/clerk';

const saved='dotOauthRequest';
/** Where a customer approves ChatGPT. Clerk sends them here during sign-in. */
function Consent(){
  const {isLoaded,isSignedIn}=useAuth();
  const hasRequest=new URLSearchParams(location.search).has('client_id');
  useEffect(()=>{
    if(!isLoaded)return;
    if(!isSignedIn&&hasRequest){
      // The request is too long to pass through the sign-in address, so keep it in this tab.
      sessionStorage.setItem(saved,location.search);
      location.replace('/login?next=/oauth-consent');
    }else if(isSignedIn&&!hasRequest){
      const request=sessionStorage.getItem(saved);
      sessionStorage.removeItem(saved);
      if(request)location.replace('/oauth-consent'+request);
    }
  },[isLoaded,isSignedIn,hasRequest]);
  return <main style={{minHeight:'100vh',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:24,padding:20,boxSizing:'border-box',background:'#222',color:'#fff',fontFamily:'Figtree,Arial,sans-serif'}}>
    <img src="/logo.svg" width="72" height="72" alt="Dot"/>
    {isLoaded&&isSignedIn&&hasRequest?<OAuthConsent/>:<p role="status">{isLoaded&&!hasRequest?'Start again from ChatGPT to connect your Dot account.':'Loading…'}</p>}
  </main>;
}
export default function OAuthConsentPage(){
  return <ClerkProvider publishableKey={clerkPubKey} proxyUrl={clerkProxyUrl} signInUrl="/login" signUpUrl="/signup"
    localization={{oauthConsent:{subtitle:'wants to access Dot on behalf of {{identifier}}'}}}><Consent/></ClerkProvider>;
}
