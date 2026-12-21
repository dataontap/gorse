// Keep the previous application's integrations and credentials out of this process.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { directDatabaseUrl, validateProductionConfig } from './production-config.mjs';
const prod=process.env.NODE_ENV==='production';
const env={};
for(const name of ['PATH','HOME','LANG','PORT','NODE_ENV','DOT_DATABASE_URL','CLERK_SECRET_KEY','CLERK_PUBLISHABLE_KEY','VITE_CLERK_PUBLISHABLE_KEY','VITE_CLERK_PROXY_URL','REPL_ID','REPLIT_DEV_DOMAIN','REPLIT_DOMAINS','REPLIT_DEPLOYMENT']) {
  if(process.env[name]) env[name]=process.env[name];
}
for(const k of ["REPLIT_CONNECTORS_HOSTNAME","REPLIT_CONNECTORS_AUDIENCE","REPLIT_CLI","REPL_IDENTITY","REPLIT_CONRUN","REPLIT_DEPLOYMENT_ENVIRONMENT","REPLIT_DEPLOYMENT_ID"]) if(process.env[k]) env[k]=process.env[k];
if(prod) {
  validateProductionConfig(process.env);
  env.DOT_DATABASE_URL=directDatabaseUrl(env.DOT_DATABASE_URL);
}
for(const key of ['SESSION_SECRET','WNOC_API_KEY','WNOC_API_SECRET']) {
  env[key]=(prod && process.env['DOT_'+key]) || randomBytes(48).toString('hex');
}
if(prod){
  for(const key of ["CREDENTIAL_ENCRYPTION_KEY","WNOC_API_KEY","WNOC_API_SECRET"]) {
    if(!process.env["DOT_"+key])throw Error(`Dedicated Dot ${key} required`);
    env[key]=process.env["DOT_"+key];
  }
}
if(prod && process.env.DOT_IMEI_COMPATIBILITY_KEY) env.IMEI_COMPATIBILITY_KEY=process.env.DOT_IMEI_COMPATIBILITY_KEY;
// Preview has no carrier credentials. Use dedicated production credentials only.
if(prod){
  env.OXIO_ENV='production';
  for(const key of ['KEY','AUTH_TOKEN','BRAND_ID']) {
    const value=process.env['DOT_CARRIER_'+key];
    if(value)env['OXIO_PROD_'+key]=value;
  }
  env.DOT_LIVE_CHECKOUT=process.env.DOT_LIVE_CHECKOUT;
}
env.APP_SKIP_AUTOMATIC_JOBS='1';
const child=spawn(process.execPath,prod?['dist/index.js']:['--import','tsx','server/index.ts'],{env,stdio:'inherit'});
for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>child.kill(signal));
child.on('exit',code=>process.exit(code??1));
