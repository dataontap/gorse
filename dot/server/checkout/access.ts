// After an eSIM is issued: email a private link that shows the activation code once.
import {createHash,createHmac} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import express,{type Express} from 'express';
import {rateLimit} from 'express-rate-limit';
import {sessionPool as pool} from '@shared/db';
import {ESIM_APN,ESIM_SETUP_EMAIL,esimSetupHtml,esimSetupText} from '@shared/esim-setup';
import {extractLineDetails,getLine,generateLpaQrDataUrl} from '../oxio-client';
import {refreshOxioLinesForUser} from '../oxio-line-refresh';
import {getUncachableStripeClient} from '../stripeClient';
import {earns,live,origin} from './stripe';

type Table='dot_acp_orders'|'dot_esim_orders';
const tables:Table[]=['dot_acp_orders','dot_esim_orders'];
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
/** Rebuilt from a server secret, so a retried email carries the same link and nothing readable is stored. */
function accessToken(orderId:string,version:number){
  const secret=process.env.CREDENTIAL_ENCRYPTION_KEY||process.env.SESSION_SECRET;
  if(!secret)throw Error('Link secret is not configured');
  return createHmac('sha256',secret).update(`dot-esim-access-v1:${orderId}:${version}`).digest('base64url');
}

/** A refunded or disputed payment must not deliver an eSIM. Asks Stripe, so it is never out of date. */
export async function paymentReversed(sessionId:string){
  const session=await (await getUncachableStripeClient()).checkout.sessions.retrieve(sessionId,{expand:['payment_intent.latest_charge']});
  const intent=session.payment_intent, charge=intent&&typeof intent==='object'?intent.latest_charge:null;
  if(session.livemode!==live||session.id!==sessionId||session.payment_status!=='paid'||!charge||typeof charge!=='object')throw Error('Payment could not be checked');
  return charge.refunded||charge.amount_refunded>0||charge.disputed;
}

/** Sandbox orders never reach the carrier. They get a labelled profile that no phone can install. */
export const sandboxLine=async(orderId:string)=>`TEST-${digest(orderId).slice(0,24)}`;
type Details={iccid:string|null;lpa:string;test:boolean};
async function lineDetails(lineId:string,guest=false):Promise<Details|null>{
  if(!live&&lineId.startsWith('TEST-'))return {iccid:null,lpa:`LPA:1$invalid.example$TEST-NOT-INSTALLABLE-${lineId.slice(5)}`,test:true};
  if(guest){
    if(!live)return null;
    const current=await getLine(lineId);
    if(current.lineId!==lineId)return null;
    const {iccid,activationUrl,activationCode}=extractLineDetails(current);
    const code=activationUrl||activationCode;
    return code?{iccid,lpa:code.startsWith('LPA:')?code:`LPA:${code}`,test:false}:null;
  }
  const {rows:[line]}=await pool.query('SELECT iccid,coalesce(activation_url,activation_code) AS lpa FROM oxio_lines WHERE line_id=$1',[lineId]);
  return line?.lpa?{iccid:line.iccid,lpa:line.lpa.startsWith('LPA:')?line.lpa:`LPA:${line.lpa}`,test:false}:null;
}

type Delivery={guestOrder?:string;key:string;email:string;link:string;expiresAt:Date;test:boolean};
export async function sendAccessEmail({guestOrder,key,email,link,expiresAt,test}:Delivery){
  const site=origin(), expires=expiresAt.toLocaleString('en-US',{dateStyle:'long',timeStyle:'short',timeZone:'UTC'})+' UTC';
  const note=test?'TEST ONLY. No real payment was taken and this eSIM cannot be installed.':'';
  const plans=`${site}/signup?next=/me/plans`;
  const receipt=guestOrder?`Payment confirmed: US$1.00, one time. Reference: ${guestOrder}. iOS: Settings → Cellular → Add eSIM → Use QR Code. Android: Settings → Network & internet → SIMs → Add eSIM. Scan the QR code. Help: support@dotmobile.app.`:'';
  const message={subject:`${test?'[TEST] ':''}Your Dot eSIM is ready`,
    text:`${note?note+'\n\n':''}Your Dot eSIM is ready.\n${receipt}\nOpen this private link to see your QR code and activation code:\n${link}\n\nThe link works once and expires on ${expires}. Do not forward it. Open it on a different screen from the phone you are setting up, so you can scan the code.\n\nThis is an eSIM profile only. No data plan is included.\n\n${earns(100)} They go to your Dot wallet. ${guestOrder?`\n\nYOUR DOT ACCOUNT\nThis email address is your Dot account. Set a password or sign in to see your eSIM, QR code and DOTM at any time:\n${plans}`:`Sign in to see it at ${site}/me/billing`}\n\n${esimSetupText()}\n\nLink expired? Sign up or sign in with this email address at ${site}/signup and open Plans.`,
    html:`<div style="background:#222;color:#fff;font-family:Arial,sans-serif;padding:32px"><div style="max-width:480px;margin:auto">
<img src="${site}/favicon.png" width="56" height="56" alt="Dot"><h1 style="color:#fff478;font-size:28px">Your Dot eSIM is ready</h1>${note?`<p><strong>${note}</strong></p>`:''}
${receipt?`<p>${receipt}</p>`:''}<p>Open your private link to see your QR code and activation code.</p>
<p style="margin:24px 0"><a href="${link}" style="display:inline-block;background:#509aff;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">Get my eSIM</a></p>
<p>The link works once and expires on ${expires}. Do not forward it. Open it on a different screen from the phone you are setting up, so you can scan the code.</p>
<p>This is an eSIM profile only. No data plan is included.</p>
<p>${earns(100)} They go to your Dot wallet.${guestOrder?'':` <a style="color:#8fb2f2" href="${site}/me/billing">Sign in to see it</a>.`}</p>
${guestOrder?`<h2 style="font-size:20px">Your Dot account</h2><p>This email address is your Dot account. Set a password or sign in to see your eSIM, QR code and DOTM at any time.</p>
<p style="margin:24px 0"><a href="${plans}" style="display:inline-block;border:1px solid #509aff;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">Open my Dot account</a></p>`:''}
${esimSetupHtml()}
<p>Link expired? <a style="color:#8fb2f2" href="${site}/signup">Sign up or sign in</a> with this email address and open Plans.</p></div></div>`};
  const apiKey=process.env.DOT_ESIM_EMAIL_KEY, from=process.env.DOT_ESIM_EMAIL_FROM;
  // Outside production, only the email provider's own test inbox gets real mail.
  if(!live&&!(apiKey&&email.endsWith('@resend.dev'))){
    const box=path.resolve('../.dot-dev/mail');
    await mkdir(box,{recursive:true,mode:0o700});
    await writeFile(path.join(box,`${key}.json`),JSON.stringify({to:email,...message}),{mode:0o600});
    return;
  }
  if(!apiKey||!from)throw Error('eSIM email is not configured');
  const response=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(15000),
    // The same key on a retry means the customer never gets the same email twice.
    headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json','Idempotency-Key':key},
    body:JSON.stringify({from:/</.test(from)?from:`Dot <${from}>`,to:[email],...message})});
  if(!response.ok)throw Error(`Email provider returned ${response.status}`);
}

/** Email issued eSIMs. A failed email is retried with growing pauses for about nine hours. */
export async function sendAccessEmails(send=sendAccessEmail,refresh:(userId:string)=>Promise<unknown>=refreshOxioLinesForUser,reversed=paymentReversed){
  for(const table of tables){
    // The link and its expiry are fixed before the first attempt. A link about to expire is replaced.
    const renew=`(o.access_expires_at IS NULL OR o.access_expires_at<now()+interval '1 hour')`;
    const {rows}=await pool.query(`UPDATE ${table} o SET email_attempts=o.email_attempts+1,email_attempt_at=now(),
        access_version=o.access_version+CASE WHEN ${renew} THEN 1 ELSE 0 END,access_used_at=CASE WHEN ${renew} THEN NULL ELSE o.access_used_at END,
        access_expires_at=CASE WHEN ${renew} THEN date_trunc('second',now()+interval '24 hours') ELSE o.access_expires_at END
      WHERE o.id IN (SELECT id FROM ${table} WHERE state='issued' AND live=$1 AND line_id IS NOT NULL AND emailed_at IS NULL AND revoked_at IS NULL AND email_attempts<14
        AND (email_attempt_at IS NULL OR email_attempt_at<now()-least(60,power(2,email_attempts))*interval '1 minute') ORDER BY paid_at LIMIT 5 FOR UPDATE SKIP LOCKED)
      RETURNING o.id::text,o.user_id,o.line_id,o.session_id,o.access_version,o.access_expires_at,
        ${table==='dot_acp_orders'?'o.guest_id,coalesce((SELECT email FROM dot_guest_customers WHERE id=o.guest_id),o.email)':'(SELECT email FROM users WHERE users.id=o.user_id)'} AS email`,[live]);
    for(const order of rows){
      try{
        if(await reversed(order.session_id)){await revoke(table,order.id);continue}
        let line=await lineDetails(order.line_id,!!order.guest_id);
        if(!line&&!order.guest_id){await refresh(order.user_id);line=await lineDetails(order.line_id)}
        if(!line)throw Error('Activation code is not ready');
        const token=accessToken(order.id,order.access_version);
        const {rowCount}=await pool.query(`UPDATE ${table} SET access_hash=$2 WHERE id=$1 AND access_version=$3 AND revoked_at IS NULL`,[order.id,digest(token),order.access_version]);
        if(!rowCount)continue;
        // After #, so the link never reaches server logs or link previews.
        await send({guestOrder:order.guest_id?order.id:undefined,key:`dot-esim-${order.id}-${order.access_version}`,email:order.email,link:`${origin()}/esim/access#${token}`,expiresAt:order.access_expires_at,test:line.test});
        await pool.query(`UPDATE ${table} SET emailed_at=now() WHERE id=$1 AND access_version=$2`,[order.id,order.access_version]);
      }catch{console.warn('[checkout] eSIM email failed; check retry queue')}
    }
  }
}
const revoke=(table:Table,id:string)=>pool.query(`UPDATE ${table} SET revoked_at=coalesce(revoked_at,now()),access_hash=NULL WHERE id=$1`,[id]);

/** Turn off the link as soon as anyone asks about a refunded or disputed order. */
export async function revokeIfReversed(order:{id:string;state:string;session_id:string;revoked_at:Date|null;guest_intent?:string|null},reversed=paymentReversed){
  if((order.state==='issued'||order.guest_intent)&&!order.revoked_at&&await reversed(order.session_id)){await revoke('dot_acp_orders',order.id);return true}
  return false;
}

/** Replace the link and email it again, to the order's own address only. */
export async function resendAccess(orderId:string):Promise<'queued'|'recent'|'limit'|'unavailable'>{
  const {rows:[order]}=await pool.query(`SELECT state,revoked_at,line_id,emailed_at,access_version,emailed_at>now()-interval '2 minutes' AS recent FROM dot_acp_orders WHERE id=$1 AND live=$2`,[orderId,live]);
  if(!order||order.state!=='issued'||order.revoked_at||!order.line_id)return 'unavailable';
  if(order.recent||!order.emailed_at)return 'recent';
  if(order.access_version>=10)return 'limit';
  const {rowCount}=await pool.query(`UPDATE dot_acp_orders SET emailed_at=NULL,email_attempts=0,email_attempt_at=NULL,access_expires_at=NULL,access_hash=NULL
    WHERE id=$1 AND access_version=$2 AND emailed_at IS NOT NULL AND state='issued' AND revoked_at IS NULL`,[orderId,order.access_version]);
  return rowCount?'queued':'recent';
}

/** Show the code once. The link is used up only when everything needed is ready to show. */
export async function redeem(token:unknown,reversed=paymentReversed){
  if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
  const hash=digest(token), usable='access_hash=$1 AND live=$2 AND state=\'issued\' AND revoked_at IS NULL AND access_used_at IS NULL AND access_expires_at>now()';
  for(const table of tables){
    const {rows:[order]}=await pool.query(`SELECT id,line_id,session_id${table==='dot_acp_orders'?',guest_id':''} FROM ${table} WHERE ${usable}`,[hash,live]);
    if(!order)continue;
    if(await reversed(order.session_id)){await revoke(table,order.id);return null}
    const line=await lineDetails(order.line_id,!!order.guest_id), qr=line&&await generateLpaQrDataUrl(line.lpa);
    if(!line||!qr)throw Error('Activation code is not ready');
    const {rowCount}=await pool.query(`UPDATE ${table} SET access_used_at=now() WHERE ${usable}`,[hash,live]);
    return rowCount?{code:line.lpa,iccid:line.iccid,qr,test:line.test,apn:ESIM_APN,setup:ESIM_SETUP_EMAIL}:null;
  }
  return null;
}

export function accessRoutes(app:Express){
  app.get('/esim/thanks',(_req,res)=>{
    const button='display:block;text-align:center;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:6px;margin:12px 0;';
    res.set('Cache-Control','no-store').send(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Dot eSIM</title><body style="margin:0;background:#222"><main style="box-sizing:border-box;color:#fff;font:18px/1.6 Arial,sans-serif;max-width:480px;margin:auto;padding:10vh 24px"><img src="/logo.svg" width="72" alt="Dot"><h1 style="color:#fff478;line-height:1.2">Next: open your Dot account</h1>
<p>The email you used at checkout is your Dot account. Use that exact address, including any + alias, to see your eSIM and QR code.</p>
<a style="${button}background:#509aff;color:#111" href="/signup?next=/me/plans">First time? Set a password</a>
<a style="${button}border:1px solid #509aff;color:#fff" href="/login?next=/me/plans">Sign in</a>
<p>Once Stripe confirms payment, we’ll also email “Your Dot eSIM is ready” with a private link to your QR code. It is separate from the Stripe receipt. No data plan is included.</p>
<p>Nothing after a few minutes? Check spam, then contact support@dotmobile.app with your order reference. Do not pay again.</p></main></body></html>`);
  });
  app.get('/esim/access' ,(_req,res)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex',
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
    res.sendFile(path.resolve(live?'dist/public':'client/public','esim-access.html'));
  });
  app.post('/api/dot/esim-access',rateLimit({windowMs:60000,limit:20}),express.json({limit:'1kb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{
      const profile=await redeem(req.body?.token);
      return profile?res.json(profile):res.sendStatus(404);
    }catch{console.warn('[checkout] eSIM link could not be opened');return res.sendStatus(503)}
  });
}
