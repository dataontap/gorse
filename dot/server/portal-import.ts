import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import {parse} from 'parse5';
import sharp from 'sharp';
const fonts=['Figtree','Inter','Arial','Roboto','Open Sans','Lato','Montserrat','Poppins','Georgia','Verdana','Trebuchet MS','Nunito','Raleway','Source Sans Pro','Ubuntu','Oswald','Playfair Display'];
export function publicSite(input:string){const u=new URL(input);if(u.protocol!=='https:'||u.username||u.password||u.port||net.isIP(u.hostname)||!u.hostname.includes('.')||u.hostname.startsWith('['))throw Error('Use a public HTTPS website');return u;}
async function fetchAsset(input:string,max:number,signal:AbortSignal){let url=publicSite(input);
 for(let i=0;i<4;i++){
  signal.throwIfAborted();const ips=await Promise.race([dns.resolve4(url.hostname),new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(Error('Timed out')),{once:true}))]);
  if(!ips.length||ips.some(ip=>ipaddr.parse(ip).range()!=='unicast'))throw Error('Only public destinations are supported');
  // Connect to the authorized IP, but verify TLS and route by the original hostname.
  const resp=await new Promise<import('node:http').IncomingMessage>((resolve,reject)=>https.get({hostname:ips[0],servername:url.hostname,headers:{Host:url.host,Accept:'*/*','Accept-Encoding':'identity'},path:url.pathname+url.search,agent:false,signal},resolve).on('error',reject));
  if([301,302,303,307,308].includes(resp.statusCode??0)&&resp.headers.location){resp.destroy();url=publicSite(new URL(resp.headers.location,url).href);continue;}
  if(resp.statusCode!==200){resp.destroy();throw Error('Website unavailable');}
  const chunks:Buffer[]=[];let size=0;for await(const chunk of resp){size+=chunk.length;if(size>max){resp.destroy();throw Error('Asset too large');}chunks.push(chunk);}
  return {url,body:Buffer.concat(chunks),type:String(resp.headers['content-type']??'').split(';')[0].trim().toLowerCase()};
 }throw Error('Too many redirects');}
export async function suggestBrand(url:string){const signal=AbortSignal.timeout(7500);const page=await fetchAsset(url,512000,signal);if(page.type!=='text/html')throw Error('Expected HTML');
 const result:Record<string,string>={};const colors:string[]=[];const icons:string[]=[];let css='';let stylesheet='';
 const stack:any[]=[parse(page.body.toString('utf8'))];while(stack.length){const n=stack.pop();const a=Object.fromEntries((n.attrs??[]).map((x:any)=>[x.name,x.value]));
 if(n.tagName==='style')css+=' '+(n.childNodes??[]).map((x:any)=>x.value??'').join('');if(a.style)css+=' '+a.style;
 if(n.tagName==='meta'&&a.name==='theme-color'&&/^#[a-f0-9]{6}$/i.test(a.content))colors.unshift(a.content);
 if(n.tagName==='link'&&a.rel==='stylesheet'&&!stylesheet)stylesheet=a.href;
 if(n.tagName==='link'&&/\bicon\b/i.test(a.rel??'')&&a.href)icons.push(a.href);if(n.tagName==='img'&&/logo/i.test(a.alt??'')&&a.src)icons.unshift(a.src);
 if(n.childNodes)for(let i=n.childNodes.length-1;i>=0;i--)stack.push(n.childNodes[i]);}
 if(stylesheet){try{const sheet=await fetchAsset(new URL(stylesheet,page.url).href,256000,signal);if(sheet.type==='text/css')css+=' '+sheet.body.toString('utf8');}catch{/* optional; no CSS returned to browser */}}
 for(const m of css.matchAll(/#([a-f\d]{6}|[a-f\d]{3})(?![a-f\d])/ig)){const color=m[1].length===3?'#'+[...m[1]].map(c=>c+c).join(''):m[0];if(!colors.includes(color))colors.push(color);if(colors.length>=2)break;}
 if(colors[0])result.primaryColor=colors[0];if(colors[1])result.secondaryColor=colors[1];const family=css.match(/font-family\s*:\s*([^;}]{1,160})/i)?.[1];if(family)result.fontFamily=fonts.find(f=>family.toLowerCase().includes(f.toLowerCase()))??(/\bserif\b/i.test(family)&&!/sans-serif/i.test(family)?'Georgia':'system-ui');
 for(const src of icons.slice(0,2)){try{const img=await fetchAsset(new URL(src,page.url).href,500000,signal);const image=sharp(img.body,{limitInputPixels:4_000_000,failOn:'warning'});if(!['png','jpeg','webp'].includes((await image.metadata()).format??''))continue;const body=await image.resize(256,256,{fit:'inside',withoutEnlargement:true}).png().toBuffer();result.logoUrl='data:image/png;base64,'+body.toString('base64');break;}catch{/* unsupported/unavailable image: leave manual logo untouched */}}
 if(!Object.keys(result).length)throw Error('No supported brand suggestions were found');return result;}
