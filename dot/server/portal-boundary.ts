import { portalRolloutReady } from './portal-rollout';
import type {Request,Response,NextFunction} from 'express';
// A "User" preview is the signed-in person viewing their OWN account in the
// subscriber role (the user asked on 2026-12-14 that it behave exactly like their
// own account). Every route under these own-account prefixes acts on req.user,
// so reads AND changes are allowed. Other APIs keep the positive read list:
// several GET endpoints elsewhere are not safe merely because they are GETs.
const OWN_ACCOUNT_PATH=/^\/api\/(?:v1\/me|me|user360\/me|v1\/user360\/me|notifications)(?:\/|$)/;
export function previewRequestAllowed(method:string,path:string){
 if(OWN_ACCOUNT_PATH.test(path))return true;
 if(method==='POST')return ['/api/auth/logout','/api/portal/preview','/api/portal/checkout'].includes(path);
 if(method==='DELETE')return path==='/api/auth/role-view';
 if(method!=='GET')return false;
 if(['/api/auth/user','/api/portal/context','/api/portal/preview','/api/me/line','/api/user360/me','/api/notifications'].includes(path))return true;
 if(/^\/api\/v1\/(?:catalog\/(?:featured|plans(?:\/[\w-]+)?)|me\/(?:subscriptions(?:\/\d+)?|usage\/\d+(?:\/remaining)?|plan-balances|subscriptions\/topup-options|payments|payment-methods|invoices|profile|preferences|addresses|tickets(?:\/\d+)?|fulfillment-orders|payg-offer|network\/services|network360\/(?:summary|carriers|observability)|oxio\/history|broadband\/subscriptions|referral\/summary))$/.test(path))return true;
 return path==='/'||path==='/me'||/^\/me\/[\w/-]+$/.test(path)||/^\/(?:assets|src|@vite|@fs|@id|node_modules)\//.test(path)||path==='/@react-refresh'||/^\/[\w.-]+\.(?:css|js|png|jpg|webp|svg|ico|woff2?)$/.test(path);
}
export async function subscriberPortalBoundary(req:Request,res:Response,next:NextFunction){
 if(!req.user?.id)return next();const path=req.path.toLowerCase().replace(/\/+$/,'')||'/';
 if(req.session?.viewAsRole==='user' && ['owner','admin'].includes(req.user.role)){
 res.set('Cache-Control','private, no-store');if(!previewRequestAllowed(req.method,path))return res.status(403).json({error:'Subscriber preview is read-only; this action is unavailable.'});}
 const activation=req.method==='POST' && /^\/api\/v1\/me\/(?:esim\/request|oxio\/(?:activate-line|port-in)|subscriptions\/\d+\/activate)$/.test(path);
 if(activation){try{if (!await portalRolloutReady())return next();const {resolvePortal}=await import('./portal-policy');if(!(await resolvePortal(req)).row?.launched)return res.status(403).json({error:'Activation requires an unambiguous launched brand'});}catch{return res.status(503).json({error:'Unable to verify subscriber brand'});}}
 const feature= /^\/api\/(?:v1\/)?user360\/me(?:\/|$)/.test(path)?'user360':/^\/api\/v1\/me\/(?:network(?:360)?|connectivity-events)(?:\/|$)/.test(path)?'network':null;
 if(feature){try{if (!await portalRolloutReady())return next();const {resolvePortal}=await import('./portal-policy');if(!(await resolvePortal(req)).row?.features?.[feature])return res.status(403).json({error:'This feature is unavailable for this brand'});}catch{return res.status(503).json({error:'Unable to verify subscriber features'});}}
 next();}
