import {sessionPool as pool} from '@shared/db';
import {esimSetupHtml,esimSetupText} from '@shared/esim-setup';
import {generateLpaQrDataUrl} from '../oxio-client';
import {refreshOxioLinesForUser} from '../oxio-line-refresh';
import {live,origin} from './stripe';

const escape=(value:string)=>value.replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
type Delivery={orderId:string;email:string;iccid:string|null;lpa:string};
export async function sendEsimEmail({orderId,email,iccid,lpa}:Delivery){
  const key=process.env.DOT_ESIM_EMAIL_KEY, from=process.env.DOT_ESIM_EMAIL_FROM;
  if(!key||!from)throw Error('eSIM email is not configured');
  const code=lpa.startsWith('LPA:')?lpa:`LPA:${lpa}`;
  const qr=await generateLpaQrDataUrl(code);
  if(!qr)throw Error('QR code unavailable');
  const site=origin();
  const response=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(15000),
    // The same key on a retry means the customer never gets the email twice.
    headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json','Idempotency-Key':`dot-esim-${orderId}`},
    body:JSON.stringify({from:/</.test(from)?from:`Dot <${from}>`,to:[email],subject:'Your Dot eSIM is ready',
      text:`Your Dot eSIM is ready.\n\nActivation code: ${code}\n${iccid?`ICCID: ${iccid}\n`:''}\nOn your phone, open the mobile or cellular settings, choose Add eSIM, then scan the attached QR code or enter the activation code.\n\n${esimSetupText()}\n\nTo manage your eSIM, sign up with this email address at ${site}/signup`,
      html:`<div style="background:#222;color:#fff;font-family:Arial,sans-serif;padding:32px"><div style="max-width:480px;margin:auto">
<img src="${site}/favicon.png" width="56" height="56" alt="Dot"><h1 style="color:#fff478;font-size:28px">Your Dot eSIM is ready</h1>
<p>Thank you for your purchase through ChatGPT. On your phone, open the mobile or cellular settings, choose <strong>Add eSIM</strong>, then scan this code.</p>
<p style="background:#fff;padding:16px;text-align:center"><img src="cid:esim-qr-code" width="256" height="256" alt="eSIM QR code"></p>
<p>Or enter this activation code:<br><code style="word-break:break-all">${escape(code)}</code></p>${iccid?`<p>ICCID: ${escape(iccid)}</p>`:''}
${esimSetupHtml()}
<p>To manage your eSIM, <a style="color:#8fb2f2" href="${site}/signup">sign up</a> with this email address.</p></div></div>`,
      attachments:[{filename:'esim-qr-code.png',content:qr.split(',')[1],content_id:'esim-qr-code'}]})});
  if(!response.ok)throw Error(`Email provider returned ${response.status}`);
}
/** Deliver issued ChatGPT eSIMs. A failed delivery is retried, at most eight times. */
export async function sendEsimEmails(send=sendEsimEmail,refresh:(userId:string)=>Promise<unknown>=refreshOxioLinesForUser){
  const {rows}=await pool.query(`UPDATE dot_acp_orders SET email_attempts=email_attempts+1,email_attempt_at=now() WHERE id IN
    (SELECT id FROM dot_acp_orders WHERE state='issued' AND live=$1 AND emailed_at IS NULL AND email_attempts<8
      AND (email_attempt_at IS NULL OR email_attempt_at<now()-interval '2 minutes') ORDER BY paid_at LIMIT 5 FOR UPDATE SKIP LOCKED)
    RETURNING id,order_id,email,user_id,line_id`,[live]);
  for(const order of rows){
    try{
      const details=async()=>(await pool.query('SELECT iccid,coalesce(activation_url,activation_code) AS lpa FROM oxio_lines WHERE line_id=$1',[order.line_id])).rows[0];
      let line=await details();
      if(!line?.lpa){await refresh(order.user_id);line=await details()}
      if(!line?.lpa)throw Error('Activation code is not ready');
      await send({orderId:order.order_id,email:order.email,iccid:line.iccid,lpa:line.lpa});
      await pool.query('UPDATE dot_acp_orders SET emailed_at=now() WHERE id=$1',[order.id]);
    }catch(error){console.warn(`[acp] eSIM email for ${order.order_id} will be retried:`,error instanceof Error?error.message:'unknown')}
  }
}
