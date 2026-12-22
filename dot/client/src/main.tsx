import {createRoot} from 'react-dom/client';
import {dotAuthUrl} from './lib/auth-return';
const root=createRoot(document.getElementById('root')!);
const moved=dotAuthUrl(new URL(location.href));
if (moved) {
  location.replace(moved);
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
