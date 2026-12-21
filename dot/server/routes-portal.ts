import { portalRolloutReady } from './portal-rollout';
import {Router,type RequestHandler} from 'express';
import {z} from 'zod';
import rateLimit from 'express-rate-limit';
import {sessionPool} from '@shared/db';
import {requireAuth,requireOwner} from './middleware/auth';
import {matrix,portalBrand,previewChoices,resolvePortal,safeContext} from './portal-policy';
import {suggestBrand} from './portal-import';

export const portalRouter=Router();portalRouter.use(requireAuth,(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const wrap=(handler:RequestHandler):RequestHandler=>(req,res,next)=>{Promise.resolve(handler(req,res,next)).catch(()=>res.status(503).json({error:'Portal configuration could not be verified'}));};
portalRouter.use(wrap(async(req,res,next)=>{
 if (await portalRolloutReady()) return next();
 if (req.method==='GET' && req.path==='/context') return res.json({brand:{name:'Dot',logoUrl:'/favicon.png'},preview:false,features:{network:true,user360:true},checkoutStatus:'unconfigured'});
 return res.status(409).json({error:'Subscriber brand setup has not been enabled here'});
}));
const previewOwner:RequestHandler=(req,res,next)=>{if(req.user?.role!=='owner'||(req as any).brandAccess?.scoped||req.session.viewAsRole&&req.session.viewAsRole!=='user')return void res.status(403).json({error:'Unrestricted Owner or Owner subscriber preview required'});next();};
portalRouter.get('/context',wrap(async(req,res)=>res.json(safeContext(await resolvePortal(req)))));
portalRouter.get('/preview',previewOwner,wrap(async(_req,res)=>res.json(await previewChoices())));
portalRouter.post('/preview',previewOwner,wrap(async(req,res)=>{const parsed=z.object({brandId:z.string().min(1).max(128)}).strict().safeParse(req.body);if(!parsed.success||!await portalBrand(parsed.data.brandId))return res.status(404).json({error:'Preview brand unavailable'});req.session.portalPreviewBrand=parsed.data.brandId;req.session.viewAsRole='user';await new Promise<void>((ok,fail)=>req.session.save(e=>e?fail(e):ok()));res.json({preview:true});}));
const body=z.object({launched:z.boolean(),features:z.object({network:z.boolean(),user360:z.boolean()}).strict(),templateIds:z.array(z.string().regex(/^\d+$/)).max(5000).nullable(),checkoutMode:z.enum(['off','test','live'])}).strict();
async function settings(row:any){return {builtin:row.builtin,launched:row.launched,features:row.features,templateIds:row.templateIds,checkoutMode:row.checkoutMode,checkoutStatus:'unconfigured',templates:await matrix(row)};}
portalRouter.get('/settings/:id',requireOwner,wrap(async(req,res)=>{const row=await portalBrand(req.params.id,false);if(!row)return res.status(404).json({error:'Brand unavailable'});res.json(await settings(row));}));
portalRouter.put('/settings/:id',requireOwner,wrap(async(req,res)=>{const row=await portalBrand(req.params.id,false);if(!row)return res.status(404).json({error:'Brand unavailable'});const parsed=body.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid portal settings'});const s=parsed.data;
 if(row.builtin==='oxio'&&!s.launched||row.builtin==='dot'&&(s.launched||s.checkoutMode==='live')||!s.launched&&s.checkoutMode==='live')return res.status(409).json({error:'This launch or payment mode is unavailable for the selected brand'});
 if(s.templateIds){const t=await sessionPool.query(`SELECT id FROM templates WHERE is_global AND id::text=ANY($1::text[])`,[s.templateIds]);if(t.rowCount!==s.templateIds.length)return res.status(409).json({error:'Selection contains unavailable templates'});}
 await sessionPool.query(`INSERT INTO subscriber_portal_brands(brand_id,organization_id,launched,features,template_ids,checkout_mode) SELECT id,organization_id,$2,$3::jsonb,$4::text[],$5 FROM brands WHERE id=$1 ON CONFLICT(brand_id) DO UPDATE SET launched=excluded.launched,features=excluded.features,template_ids=excluded.template_ids,checkout_mode=excluded.checkout_mode`,[row.id,s.launched,JSON.stringify(s.features),s.templateIds,s.checkoutMode]);res.json(await settings(await portalBrand(row.id,false)));}));
portalRouter.post('/import',requireOwner,rateLimit({windowMs:60000,max:6}),wrap(async(req,res)=>{if(req.body?.authorized!==true||typeof req.body?.url!=='string'||req.body.url.length>2048)return res.status(400).json({error:'Supply a public HTTPS website'});try{res.json(await suggestBrand(req.body.url));}catch{res.status(422).json({error:'No supported branding could be imported from this public website. Your Brand Book was not changed.'});}}));
portalRouter.post('/checkout',(_req,res)=>res.status(409).json({error:'Hosted checkout is not configured'}));
