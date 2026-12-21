import {createRoot} from 'react-dom/client';
const root=createRoot(document.getElementById('root')!);
if (['/','/login','/signup'].includes(location.pathname)) {
  document.body.className='landing-page';
  for(const href of ['https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css','/static/style.css']){
    const link=document.createElement('link');link.rel='stylesheet';link.href=href;document.head.appendChild(link);
  }
  import('./dot/Public').then(({default:Public})=>root.render(<Public/>));
} else {
  Promise.all([import('./App'),import('./index.css')]).then(([{default:App}])=>root.render(<App/>));
}
