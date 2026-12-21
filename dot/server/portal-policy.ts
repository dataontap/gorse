import { portalRolloutReady } from './portal-rollout';
import type {PoolClient} from 'pg';
import type { Request } from 'express';
import { sessionPool } from '@shared/db';
import * as storage from './storage';
import { isVerifiedOxioPlanId } from './oxio-plan-attach';

export const defaultFeatures={network:true,user360:true};
const columns=`b.id,b.name,b.logo_url AS "logoUrl",b.primary_color AS "primaryColor",b.secondary_color AS "secondaryColor",b.font_family AS "fontFamily",p.builtin,coalesce(p.launched,false) AS launched,coalesce(p.features,'{"network":true,"user360":true}'::jsonb) AS features,p.template_ids AS "templateIds",coalesce(p.checkout_mode,'off') AS "checkoutMode"`;
const from=`FROM brands b LEFT JOIN subscriber_portal_brands p ON p.brand_id=b.id LEFT JOIN organizations o ON o.id=b.organization_id WHERE NOT EXISTS (SELECT 1 FROM subscriber_portal_aliases a WHERE a.brand_id=b.id) AND (p.brand_id IS NULL OR p.organization_id IS NOT DISTINCT FROM b.organization_id)`;
const active=` AND b.status='active' AND (b.organization_id IS NULL OR o.status='active')`;
export async function portalBrand(id:string,onlyActive=true){return (await sessionPool.query(`SELECT ${columns} ${from} ${onlyActive?active:''} AND b.id=$1`,[id])).rows[0];}
export async function previewChoices(){return (await sessionPool.query(`SELECT b.id,b.name ${from} ${active} ORDER BY p.builtin NULLS LAST,b.name`)).rows;}
export function isSubscriberPreview(req:Request){return req.session?.viewAsRole==='user' && ['owner','admin'].includes(req.user?.role??'');}
export async function accountBrandId(userId:string, db:Pick<PoolClient,'query'>=sessionPool){
 // Distinct internal evidence only. Explicit account and subscription conflicts
 // yield no context; a carrier brand ID or an organization never supplies a grant.
 const result=await db.query(`WITH evidence AS (
 SELECT brand_id FROM subscriber_portal_accounts WHERE user_id=$1
 UNION SELECT p.brand_id FROM user_subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.user_id=$1 AND s.status NOT IN ('cancelled','expired') AND p.brand_id IS NOT NULL),
 verified AS (SELECT distinct coalesce(a.canonical_id,e.brand_id) AS id FROM evidence e JOIN brands b ON b.id=e.brand_id LEFT JOIN subscriber_portal_aliases a ON a.brand_id=e.brand_id AND a.organization_id=b.organization_id)
 SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM users WHERE id=$1 AND enabled) OR EXISTS(SELECT 1 FROM oxio_lines l JOIN user_subscriptions sub ON sub.id=l.subscription_id WHERE l.user_id=$1 AND sub.user_id<>l.user_id AND l.archived_at IS NULL) THEN NULL WHEN count(*)=0 THEN (SELECT brand_id FROM subscriber_portal_brands WHERE builtin='oxio') WHEN count(*)=1 THEN min(id) END AS id FROM verified`,[userId]);return result.rows[0]?.id??null;
}
export async function resolvePortal(req:Request){
 const preview=isSubscriberPreview(req);
 const selected= preview && req.user?.role==='owner' ? req.session.portalPreviewBrand : null;
 const id=selected??await accountBrandId(req.user!.id);
 const row=id?await portalBrand(id):null;
 return {preview, row:row&&(row.launched||preview)?row:null};
}
export function safeContext({row,preview}:Awaited<ReturnType<typeof resolvePortal>>){
 const brand=row?Object.fromEntries(['id','name','logoUrl','primaryColor','secondaryColor','fontFamily'].map(k=>[k,row[k]])):null;
 if(brand){const logo=brand.logoUrl;brand.logoUrl=typeof logo==='string' && (/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(logo)||/^\/[\w./-]+$/.test(logo)&&!logo.startsWith('//')||/^https:\/\/[^@\s]+$/i.test(logo))?logo:null;}
 return {brand,preview,features:row?.features??{network:false,user360:false},checkoutStatus:'unconfigured'};
}
export function templatePlanId(template:any):string|null{let data=template.planData;try{if(typeof data==='string')data=JSON.parse(data);}catch{return null;}return typeof data?.oxioPlanId==='string'?data.oxioPlanId:null;}
export async function allowedTemplates(row:any){if(!row?.launched)return [];return (await storage.getGlobalTemplates({brandIds:[row.id]})).filter(t=>row.templateIds===null||row.templateIds.includes(String(t.id)));}
export function planScope(row:any,plan:any){return !!row?.launched && !!plan && (plan.brandId===row.id || (!plan.brandId && row.builtin==='oxio')) && (plan.serviceType==='broadband'||plan.planIdentifier==='PLAN-PAYG-GLOBAL-001'||plan.name?.toUpperCase()==='GLOBAL PAYG'||isVerifiedOxioPlanId(plan.id));}
export async function eligiblePlans(row:any,plans:any[]){
 const scoped=plans.filter(p=>planScope(row,p));if(!scoped.length)return [];
 const templates=await storage.getGlobalTemplates({administrative:true});
 const available=await allowedTemplates(row);
 const selected=scoped.filter(plan=>{const linked=templates.filter(t=>templatePlanId(t)===plan.id);return linked.length?available.some(t=>templatePlanId(t)===plan.id):row.templateIds===null;});
 const result=[];for(const plan of selected){if(await storage.getOrderableCatalogPlan(plan.id))result.push(plan);}return result;
}
export async function eligiblePlan(req:Request,id:string){if (!await portalRolloutReady()) return storage.getCatalogPlan(id);const {row}=await resolvePortal(req);if(!row?.launched)return null;const p=await storage.getPlan(id);return p?(await eligiblePlans(row,[p]))[0]??null:null;}
export async function matrix(row:any){
 const all=await storage.getGlobalTemplates({administrative:true});const allowed=await allowedTemplates(row);
 const plans=row.launched?await eligiblePlans(row,await storage.getCatalogPlans({limit:2147483647})):[];
 return all.map(t=>{const id=String(t.id);const target=templatePlanId(t);const plan=plans.find(p=>p.id===target);
 const reason=!row.launched?'Pre-launch':row.templateIds!==null&&!row.templateIds.includes(id)?'Not selected':!allowed.some(x=>x.id===t.id)?'Publication or fulfillment readiness is missing for this brand':!planScope(row,plan)||!isVerifiedOxioPlanId(target)?'No eligible published plan for this template':'Available';return {id,name:t.name,available:reason==='Available',reason};});
}
