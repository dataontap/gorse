import type {Express} from 'express';
import {rateLimit} from 'express-rate-limit';
import path from 'node:path';
export function dotRoutes(app:Express){
 const assets=path.resolve(process.env.NODE_ENV==='production'?'dist/public':'client/public');
 for(const [route,file] of Object.entries({'/privacy':'privacy','/about':'about','/terms':'terms','/download/android':'android','/esim/success':'esim-success'})){
  app.get(route,(_req,res)=>res.sendFile(path.join(assets,`${file}.html`)));
 }
 app.get('/about-oxio',(_req,res)=>res.redirect('/about'));
 app.get('/dashboard',(_req,res)=>res.redirect('/home'));
 app.post('/api/imei-compatibility',rateLimit({windowMs:60000,limit:5}),async(req,res)=>{
   const imei=req.body?.imei;
   if(typeof imei!=='string'||!/^\d{15}$/.test(imei))return res.status(400).json({success:false});
   const key=process.env.IMEI_COMPATIBILITY_KEY;
   if(!key)return res.status(503).json({success:false});
   try{
    const result=await fetch('https://deviceinsights.net/api/v1/check',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${key}`},body:JSON.stringify({imei,location:'Global',network:'OXIO'}),signal:AbortSignal.timeout(15000)});
    const data=await result.json();if(!result.ok||!data.success||!data.capabilities)throw Error();
    res.json({success:true,compatible:Boolean(data.capabilities.fourG||data.capabilities.fiveG)});
   }catch{res.status(503).json({success:false})}
 });
}
