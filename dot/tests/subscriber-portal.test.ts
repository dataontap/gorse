import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {sessionPool} from '../shared/db';
import {accountBrandId, planScope, safeContext} from '../server/portal-policy';
import {previewRequestAllowed} from '../server/portal-boundary';
import {publicSite} from '../server/portal-import';
import {setupPortalBrands} from '../server/portal-builtins';

describe('Subscriber portal boundary',()=>{
 it('allows personal reads, brand switching and exit but not orders, account changes or side-effecting GETs',()=>{
  for(const [verb,url] of [['GET','/api/me/line'],['GET','/api/v1/me/invoices'],['POST','/api/portal/preview'],['DELETE','/api/auth/role-view'],['POST','/api/v1/me/subscriptions/topup'],['PUT','/api/v1/me/profile'],['POST','/api/v1/me/oxio/activate-line'],['GET','/api/v1/me/connectivity-events'],['POST','/api/portal/checkout']])assert.ok(previewRequestAllowed(verb,url));
  for(const [verb,url] of [['GET','/api/admin/brands']])assert.equal(previewRequestAllowed(verb,url),false);
 });
 it('pre-launch and sibling brands have no plan access; legacy unbranded plans belong only to OXIO',()=>{
 const plan={id:'p',serviceType:'broadband',brandId:'A'};
 assert.equal(planScope({id:'A',launched:true},plan),true);assert.equal(planScope({id:'B',launched:true},plan),false);assert.equal(planScope({id:'A',launched:false},plan),false);
 assert.equal(planScope({id:'A',launched:true},{...plan,brandId:null}),false);assert.equal(planScope({id:'A',builtin:'oxio',launched:true},{...plan,brandId:null}),true);
 });
 it('does not return administrative settings or executable logo URLs',()=>{
 const result=safeContext({preview:false,row:{id:'a',name:'A',logoUrl:'data:text/html,untrusted',merchant:'hidden',templateIds:['1']}});assert.equal(result.brand?.logoUrl,null);assert.equal(Object.hasOwn(result.brand!,'merchant'),false);assert.equal(Object.hasOwn(result,'templateIds'),false);
 });
 it('only accepts public HTTPS website names without credentials or alternate ports',()=>{for(const value of ['file:///tmp/foo','http://example.com','https://127.0.0.1','https://example.com:8443/','https://u@example.com/'])assert.throws(()=>publicSite(value));assert.equal(publicSite('https://example.com/').protocol,'https:');});
 it('rehearses repeated initialization and explicit brand resolution in a rolled-back transaction',async()=>{
 const db=await sessionPool.connect();try{await db.query('BEGIN');const first=await setupPortalBrands(db);assert.deepEqual(first,await setupPortalBrands(db));const id=randomUUID();await db.query(`INSERT INTO users(id,email,role,enabled) VALUES($1,$2,'user',true)`,[id,`${id}@example.invalid`]);assert.equal(await accountBrandId(id,db),first.oxio);await db.query('INSERT INTO subscriber_portal_accounts(user_id,brand_id) VALUES($1,$2)',[id,first.dot]);assert.equal(await accountBrandId(id,db),first.dot);assert.equal(await accountBrandId(randomUUID(),db),null);
 // A subscription to another brand cannot silently override the account brand.
 const planId=randomUUID();
 // Exercise conflicting evidence on the pinned connection, not a real order.
 await db.query(`CREATE TEMP TABLE plans(id text,brand_id text) ON COMMIT DROP;
   CREATE TEMP TABLE user_subscriptions(id serial,user_id text,plan_id text,status text) ON COMMIT DROP;
   CREATE TEMP TABLE oxio_lines(subscription_id int,user_id text,archived_at timestamp) ON COMMIT DROP`);
 await db.query(`INSERT INTO plans VALUES($1,$2)`,[planId,first.oxio]);
 await db.query(`INSERT INTO user_subscriptions(user_id,plan_id,status) VALUES($1,$2,'active')`,[id,planId]);
 assert.equal(await accountBrandId(id,db),null);
 await db.query(`UPDATE user_subscriptions SET status='expired' WHERE user_id=$1`,[id]);
 assert.equal(await accountBrandId(id,db),first.dot);
 await db.query(`UPDATE users SET enabled=false WHERE id=$1`,[id]);
 assert.equal(await accountBrandId(id,db),null);
 }finally{await db.query('ROLLBACK');db.release();}});
});
