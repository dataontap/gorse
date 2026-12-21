import type { PoolClient } from 'pg';

// Existing rows are adopted only by explicitly reviewed internal identities. No
// first-organization heuristic. On a blank installation use reserved identities.
export interface Adoption { org?:string; dotOrg?:string; oxio?:string; dot?:string; variants?:string[] }
export async function setupPortalBrands(db:PoolClient, approved:Adoption={}) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('subscriber-portal-builtins'))`);
  const bound = (await db.query(`SELECT p.*, b.organization_id AS current_org FROM subscriber_portal_brands p JOIN brands b ON b.id=p.brand_id WHERE builtin IS NOT NULL`)).rows;
  if(bound.some(b=>!b.organization_id||b.organization_id!==b.current_org)) throw Error('Built-in organization changed; review required');
  const orgId=approved.org ?? bound.find(b=>b.builtin==='oxio')?.organization_id ?? 'portal-org-oxio';
  const org=(await db.query('SELECT id FROM organizations WHERE id=$1',[orgId])).rows[0];
  if(!org){
    if(approved.org || (await db.query(`SELECT id FROM organizations WHERE lower(name) IN ('oxio','oxio corp')`)).rowCount) throw Error('Review the existing organization identity before setup');
    await db.query(`INSERT INTO organizations(id,name,status) VALUES($1,'Dot Corp','active')`,[orgId]);
  }
  const ids:Record<string,string>={};
  for(const key of ['oxio','dot'] as const){
    const existing=bound.find(b=>b.builtin===key);
    if(existing){ids[key]=existing.brand_id;continue;}
    const candidates=(await db.query(`SELECT id,organization_id FROM brands WHERE lower(trim(name))=ANY($1::text[])`,[key==='oxio'?['oxio','oxio mobile']:['dot']])).rows;
    const brandOrg=key==='dot'?approved.dotOrg??orgId:orgId;
    const selected=approved[key];
    if(candidates.length && !selected) throw Error(`Existing ${key.toUpperCase()} candidate requires reviewed brand and organization IDs`);
    if(selected && (!approved.org || !candidates.some(c=>c.id===selected && c.organization_id===brandOrg))) throw Error(`Unverified ${key} identity`);
    const id=selected??`portal-brand-${key}`;
    if(!selected) await db.query(`INSERT INTO brands(id,organization_id,name,status,primary_color,secondary_color,font_family,logo_url) VALUES($1,$2,$3,'active',$4,$5,$6,$7)`,[id,brandOrg,key.toUpperCase(),key==='dot'?'#584293':'#204a58',key==='dot'?'#daccff':'#7fcfbd',key==='dot'?'Georgia':'Figtree',key==='oxio'?'/favicon.png':null]);
    await db.query(`INSERT INTO subscriber_portal_brands(brand_id,organization_id,builtin,launched) VALUES($1,$2,$3,$4)`,[id,brandOrg,key,key==='oxio']);ids[key]=id;
  }
  for(const id of approved.variants??[]){
    const v=await db.query(`SELECT id FROM brands WHERE id=$1 AND organization_id=$2 AND lower(trim(name))=ANY($3::text[])`,[id,orgId,['oxio business','business','oxio prepaid','prepaid','oxio postpaid','postpaid']]);
    if(!v.rowCount || !approved.org) throw Error('Unverified legacy variant');
    await db.query(`INSERT INTO subscriber_portal_aliases(brand_id,canonical_id,organization_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[id,ids.oxio,orgId]);
  }
  const unreviewed=await db.query(`SELECT 1 FROM brands b WHERE b.organization_id=$1 AND lower(trim(b.name))=ANY($2::text[]) AND NOT EXISTS (SELECT 1 FROM subscriber_portal_aliases a WHERE a.brand_id=b.id)`,[orgId,['oxio prepaid','oxio business','oxio postpaid','prepaid','business','postpaid']]);
  if(unreviewed.rowCount)throw Error('Review legacy variant identities before setup');
  return ids;
}
