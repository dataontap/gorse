// Local-only inventory/rehearsal. No production switch exists.
import {readFileSync} from 'node:fs';
import {sessionPool} from '../shared/db';
import {setupPortalBrands} from '../server/portal-builtins';
async function run(){
 if(process.env.REPLIT_DEPLOYMENT==='1'||process.env.NODE_ENV!=='development') throw Error('Development only');
 const mode=process.argv[2]??'inventory';if(!['inventory','rehearse','apply'].includes(mode))throw Error('Use inventory, rehearse, or apply');
 const db=await sessionPool.connect();
 try{
 await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
 const inventory=async()=> (await db.query(`SELECT (SELECT count(*) FROM users) accounts,(SELECT count(*) FROM oxio_lines) lines,(SELECT count(*) FROM user_subscriptions) subscriptions,(SELECT count(*) FROM oxio_lines WHERE subscription_id IS NULL) lines_without_subscription,(SELECT count(*) FROM users u WHERE NOT EXISTS (SELECT 1 FROM user_subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.user_id=u.id AND p.brand_id IS NOT NULL AND s.status <> 'cancelled')) accounts_without_plan_brand,(SELECT count(*) FROM (SELECT s.user_id FROM user_subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status<>'cancelled' GROUP BY s.user_id HAVING count(distinct p.brand_id)>1) x) conflicting_accounts,(SELECT count(*) FROM oxio_lines l JOIN user_subscriptions s ON s.id=l.subscription_id WHERE s.user_id<>l.user_id) conflicting_lines`)).rows[0];
 const before=await inventory(); console.log('Account and line inventory',before);
 const candidates=(await db.query(`SELECT id,name,organization_id FROM brands WHERE lower(trim(name)) IN ('oxio','oxio mobile','dot','oxio prepaid','prepaid','oxio business','business','oxio postpaid','postpaid')`)).rows;console.log('Brand candidates',candidates);
 const fks=await db.query(`SELECT c.conrelid::regclass::text AS tab,a.attname AS col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1] WHERE c.contype='f' AND c.confrelid='brands'::regclass`);
 for(const {tab,col} of fks.rows){if(!/^\w+$/.test(tab)||!/^\w+$/.test(col))throw Error('Unexpected dependency identifier');const n=(await db.query(`SELECT count(*) AS n FROM "${tab}" WHERE "${col}"=ANY($1::varchar[])`,[candidates.map(c=>c.id)])).rows[0].n;if(Number(n)) console.log('Historical dependency',tab,col,n);}
 if(mode==='inventory'){await db.query('ROLLBACK');return;}
 await db.query(readFileSync('migrations/0037_subscriber_portal.sql','utf8'));
 const approved=process.argv[3]?JSON.parse(readFileSync(process.argv[3],'utf8')):{};
 await setupPortalBrands(db,approved);await setupPortalBrands(db,approved);
 if(JSON.stringify(before)!==JSON.stringify(await inventory()))throw Error('Reconciliation failed');
 await db.query(mode==='apply'?'COMMIT':'ROLLBACK');console.log(mode==='apply'?'Committed local portal configuration':'Rehearsal rolled back; source counts unchanged');
 } catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();await sessionPool.end();}}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
