// Pass only explicitly approved integrations to Dot.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { carrierEnvironment, directDatabaseUrl, validateProductionConfig } from './production-config.mjs';
const prod=process.env.NODE_ENV==='production';
const env={};
for(const name of ['PATH','HOME','LANG','PORT','NODE_ENV','DOT_DATABASE_URL','CLERK_SECRET_KEY','CLERK_PUBLISHABLE_KEY','VITE_CLERK_PUBLISHABLE_KEY','VITE_CLERK_PROXY_URL','REPL_ID','REPLIT_DEV_DOMAIN','REPLIT_DOMAINS','REPLIT_DEPLOYMENT','GITHUB_ACTIVITY_BRANCH','DOT_GUEST_CHECKOUT','DOT_ESIM_SUPPORT_MCP']) {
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
Object.assign(env, carrierEnvironment(process.env));
// Invite links, QR codes and email links use Dot's own address, not replit.app.
if(prod)env.APP_URL='https://gorse.dotmobile.app';
if(prod && process.env.DOT_LIVE_CHECKOUT==='enabled')env.DOT_LIVE_CHECKOUT='enabled';
// General app email stays off. Support has a separate production-only switch.
if(prod && process.env.REPLIT_DEPLOYMENT==="1" && process.env.DOT_SUPPORT_MAIL==="enabled"){
  if(process.env.RESEND_API_KEY)env.DOT_SUPPORT_KEY=process.env.RESEND_API_KEY;
  for(const name of ["DOT_SUPPORT_WEBHOOK_SECRET","DOT_SUPPORT_FORWARD_TO"])if(process.env[name])env[name]=process.env[name];
}
if(prod){
  if(process.env.RESEND_API_KEY)env.DOT_ESIM_EMAIL_KEY=process.env.RESEND_API_KEY;
  if(process.env.FROM_EMAIL)env.DOT_ESIM_EMAIL_FROM=process.env.FROM_EMAIL;
  if(process.env.STRIPE_ACP_WEBHOOK_SECRET)env.STRIPE_ACP_WEBHOOK_SECRET=process.env.STRIPE_ACP_WEBHOOK_SECRET;
}
// DOTM rewards. This key controls the token contract, so the preview only gets it
// for a deliberate Sepolia test (DOT_TEST_MINT=1). The network is fixed by NODE_ENV.
if(prod?process.env.DOT_TOKEN_MINTING==='enabled':process.env.DOT_TEST_MINT==='1'){
  Object.assign(env,{DOT_TOKEN_MINTING:'enabled',DOT_REWARD_KEY:process.env.ADMIN_PRIVATE_KEY?.trim()});
  for(const key of ['INFURA_API_KEY','INFURA_API_KEY_SECRET'])env[key]=process.env[key]?.trim();
  // Rewards are still recorded without these, and are sent once they are set.
  if(!env.DOT_REWARD_KEY||!env.INFURA_API_KEY||!env.INFURA_API_KEY_SECRET)console.warn('[rewards] Minting is paused: ADMIN_PRIVATE_KEY, INFURA_API_KEY or INFURA_API_KEY_SECRET is missing');
}
// Built-in AI agents use Gemini through Replit's managed access, billed to Replit credits.
const gemini=['AI_INTEGRATIONS_GEMINI_API_KEY','AI_INTEGRATIONS_GEMINI_BASE_URL'];
if(gemini.every(k=>process.env[k])) for(const k of gemini) env[k]=process.env[k];
else console.warn('[ai] Built-in AI agents are off: Gemini access is not set up');
// Customer voices, voice cloning and speech-to-text.
if(process.env.ElevenLabs_Key) env.ELEVENLABS_API_KEY=process.env.ElevenLabs_Key.trim();
env.APP_SKIP_AUTOMATIC_JOBS='1';
const child=spawn(process.execPath,prod?['dist/index.js']:['--import','tsx','server/index.ts'],{env,stdio:'inherit'});
for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>child.kill(signal));
child.on('exit',code=>process.exit(code??1));
