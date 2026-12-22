import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dotAuthUrl} from '../client/src/lib/auth-return';

test('every old sign-in address opens the one Dot form',()=>{
  const at=(path:string)=>dotAuthUrl(new URL(path,'https://dot.example'));
  assert.equal(at('/sign-in'),'/login');
  assert.equal(at('/sign-in/factor-one?error=sso_migrated'),'/login?error=sso_migrated');
  assert.equal(at('/sign-up?invite=abc'),'/signup?invite=abc');
  assert.equal(at('/sign-in?redirect_url='+encodeURIComponent('https://dot.example/me/plans?a=1')),'/login?next=%2Fme%2Fplans%3Fa%3D1');
  assert.equal(at('/sign-in?redirect_url='+encodeURIComponent('https://evil.example/x')),'/login','other sites are ignored');
  assert.equal(at('/sign-in?redirect_url='+encodeURIComponent('https://dot.example/oauth-consent?client_id=c')),'/oauth-consent?client_id=c');
  for(const path of ['/login','/signup','/','/sign-insurance'])assert.equal(at(path),null);
});
