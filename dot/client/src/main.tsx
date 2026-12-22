import {createRoot} from 'react-dom/client';
const root=createRoot(document.getElementById('root')!);
// Clerk sends signed-out customers who are connecting ChatGPT to /sign-in. The
// approval page uses Dot's own email sign-in and returns them afterwards.
const next=new URLSearchParams(location.search).get('redirect_url');
const consent=next&&/^\/sign-(in|up)$/.test(location.pathname)&&URL.canParse(next)?new URL(next):null;
if (consent?.origin===location.origin&&consent.pathname==='/oauth-consent') {
  location.replace(consent.href);
} else if (location.pathname==='/oauth-consent') {
  document.body.style.margin='0';
  import('./dot/OAuthConsent').then(({default:Consent})=>root.render(<Consent/>));
} else if (['/','/login','/signup'].includes(location.pathname)) {
  document.body.className='landing-page';
  for(const href of ['https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css','/static/style.css']){
    const link=document.createElement('link');link.rel='stylesheet';link.href=href;document.head.appendChild(link);
  }
  import('./dot/Public').then(({default:Public})=>root.render(<Public/>));
} else {
  Promise.all([import('./App'),import('./index.css')]).then(([{default:App}])=>root.render(<App/>));
}
