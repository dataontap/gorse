#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
store=$(mktemp -d /tmp/dot-owner.XXXXXXXX)
trap 'pg_ctl -D "$store/pg" -m immediate stop >/dev/null || true; rm -rf "$store"' EXIT
initdb -D "$store/pg" -A trust -U dot --no-locale -E UTF8 >/dev/null
pg_ctl -D "$store/pg" -o "-h '' -k $store -p 5557" -l "$store/log" start
createdb -h "$store" -p 5557 -U dot dot_preview
pg_dump -h "$(dirname "$PWD")/.dot-dev" -p 5556 -U dot -d dot_preview -n public --schema-only | sed 's/^CREATE SCHEMA public;/CREATE SCHEMA IF NOT EXISTS public;/' | psql -h "$store" -p 5557 -U dot -d dot_preview -q -v ON_ERROR_STOP=1 >/dev/null
if ! psql -h "$store" -p 5557 -U dot -d dot_preview -Atc "select 1 from pg_trigger where tgname='dot_guard_owner'"|grep -qx 1; then
 psql -h "$store" -p 5557 -U dot -d dot_preview -v owner_email=owner-test@example.invalid -f owner-lock.sql
else
 psql -h "$store" -p 5557 -U dot -d dot_preview -v ON_ERROR_STOP=1 -c "begin;alter table invites disable trigger dot_guard_invitation;insert into invites(email,role,status,token) values('owner-test@example.invalid','owner','pending',gen_random_uuid());alter table invites enable trigger dot_guard_invitation;commit;"
fi
export DOT_DATABASE_URL="postgresql://dot@localhost:5557/dot_preview?host=$store"
node --import tsx --input-type=module <<'JS'
import {sessionPool as pool} from '@shared/db';import {linkVerifiedIdentity,verifiedEmailProfile} from './server/clerk-auth.ts';import assert from 'node:assert/strict';
const email='owner-test@example.invalid',opts={issuer:'https://test.invalid'};
const profile=status=>verifiedEmailProfile('test_subject',{emailAddresses:[{emailAddress:email,verification:{strategy:'email_code',status}}]});assert.throws(()=>profile('unverified'));
const deny=async q=>assert.rejects(pool.query(q),e=>e.code==='P0001');
await deny(`delete from invites`);await deny(`update invites set status='retracted'`);await deny(`insert into users(email,role) values('other@example.invalid','owner')`);await deny(`insert into users(email,role) values('owner-test@example.invalid','owner')`);
const r=await linkVerifiedIdentity(profile('verified'),opts);assert.equal(r.inviteRole,'owner');assert.equal((await linkVerifiedIdentity(profile('verified'),opts)).via,'existing');
for(const sql of [`delete from users`,`update users set role='user'`,`update users set email='changed@example.invalid'`,`update users set enabled=false`,`update auth_identities set revoked_at=now()`,`delete from auth_identities`,`update auth_identities set subject='other'`,`insert into invites(email,role) values('other@example.invalid','owner')`,`delete from invites`])await deny(sql);
await pool.query('update auth_identities set last_seen_at=now()');await pool.query(`insert into users(email) values ('other@example.invalid')`);await deny(`update users set role='owner' where role='user'`);
const {rows}=await pool.query(`select u.role,i.status from users u join invites i on i.accepted_by_user_id=u.id`);assert.deepEqual(rows,[{role:'owner',status:'accepted'}]);console.log('Owner claim and lock checks passed');process.exit(0)
JS
