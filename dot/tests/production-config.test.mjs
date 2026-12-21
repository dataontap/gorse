import {test} from 'node:test';
import assert from 'node:assert/strict';
import {directDatabaseUrl, validateProductionConfig} from '../production-config.mjs';

const config = {
  DOT_DATABASE_URL: 'postgresql://new.example.com/dot_production?sslmode=verify-full',
  NEON_DATABASE_URL: 'postgresql://old-pooler.example.com/legacy',
  CLERK_PUBLISHABLE_KEY: 'pk_live_' + Buffer.from('clerk.example.com$').toString('base64'),
  CLERK_SECRET_KEY: 'sk_live_' + 'placeholder',
  DOT_SESSION_SECRET: 'a'.repeat(32),
  DOT_CREDENTIAL_ENCRYPTION_KEY: 'b'.repeat(32),
};
test('accept isolated production configuration', () => validateProductionConfig(config));
test('use direct Neon sessions without changing the account, database or TLS options', () => {
  const direct = 'postgresql://dot_app@ep-demo.c-11.us-east-2.aws.neon.tech/dot_production?sslmode=require&channel_binding=require';
  assert.equal(directDatabaseUrl(direct.replace('ep-demo.', 'ep-demo-pooler.')), direct);
  assert.equal(directDatabaseUrl(direct), direct);
  const other = direct.replace('ep-demo.', 'ep-demo-pooler.').replace('neon.tech', 'example.org');
  assert.equal(directDatabaseUrl(other), other);
});
for (const [name, override] of Object.entries({
  'legacy host through direct connection': {DOT_DATABASE_URL: config.DOT_DATABASE_URL.replace('new.', 'old.')},
  'database override': {DOT_DATABASE_URL: config.DOT_DATABASE_URL + '&database=legacy'},
  'preview database': {DOT_DATABASE_URL: config.DOT_DATABASE_URL.replace('production', 'preview')},
  'disabled TLS': {DOT_DATABASE_URL: config.DOT_DATABASE_URL.replace('verify-full', 'disable')},
  'development Clerk server': {CLERK_SECRET_KEY: 'sk_test_placeholder'},
  'missing Clerk publishable key': {CLERK_PUBLISHABLE_KEY: undefined},
  'shared session and encryption secrets': {DOT_SESSION_SECRET: config.DOT_CREDENTIAL_ENCRYPTION_KEY},
})) test(`reject ${name}`, () => assert.throws(() => validateProductionConfig({...config, ...override})));
