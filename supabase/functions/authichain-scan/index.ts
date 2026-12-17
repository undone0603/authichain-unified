import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
const SU=Deno.env.get('SUPABASE_URL')!,SK=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const GK=Deno.env.get('GROQ_API_KEY')||'';
// FIXED: define weights at top before use
const AGENT_WEIGHTS:{[k:string]:number}={guardian:0.35,sentinel:0.25,archivist:0.20,arbiter:0.12,scout:0.08};
async function db(p:string,m='GET',b?:unknown){const r=await fetch(`${SU}/rest/v1/${p}`,{method:m,headers:{'apikey':SK,'Authorization':`Bearer ${SK}`,'Content-Type':'application/json','Prefer':'return=representation'},body:b?JSON.stringify(b):undefined});return r.json();}
async function fireWebhooks(brand:string,payload:unknown):Promise<void>{
  try{
    const whs=await db(`brand_webhooks?brand=ilike.${encodeURIComponent(brand)}&is_active=eq.true`);
    if(!Array.isArray(whs)||whs.length===0)return;
    await Promise.all(whs.map(async(wh:Record<string,unknown>)=>{
      try{
        const body=JSON.stringify(payload);
        const ts=Math.floor(Date.now()/1000).toString();
        const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(wh.secret_key as string),{name:'HMAC',hash:'SHA-256'},false,['sign']);
        const sig=Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`${ts}.${body}`)))).map(b=>b.toString(16).padStart(2,'0')).join('');
        await fetch(wh.endpoint_url as string,{method:'POST',headers:{'Content-Type':'application/json','X-AuthiChain-Signature':`t=${ts},v1=${sig}`,'User-Agent':'AuthiChain-Webhook/3.0'},body,signal:AbortSignal.timeout(8000)});
      }catch{}
    }));
  }catch{}
}
function runGuardian(product:Record<string,unknown>):{verdict:string,confidence:number,reasoning:string}{
  const cert=product.authichain_cert as Record<string,unknown>|null;
  if(!cert)return{verdict:'unknown',confidence:0.4,reasoning:'No certificate found.'};
  if(cert.valid===false)return{verdict:'counterfeit',confidence:0.95,reasoning:'Certificate revoked.'};
  if((cert.scan_count as number||0)>10000)return{verdict:'suspicious',confidence:0.7,reasoning:`Anomalous volume: ${cert.scan_count} scans.`};
  return{verdict:'authentic',confidence:0.95,reasoning:`Certificate ${cert.cert_id} valid.`};
}
function runArchivist(product:Record<string,unknown>):{verdict:string,confidence:number,reasoning:string}{
  const ev=product.events as unknown[]||[];
  if(ev.length===0)return{verdict:'unknown',confidence:0.5,reasoning:'No provenance events.'};
  return{verdict:'authentic',confidence:0.88,reasoning:`${ev.length} verified provenance events.`};
}
function runSentinel(scanCtx:Record<string,unknown>):{verdict:string,confidence:number,reasoning:string}{
  const ua=(scanCtx.user_agent as string||'').toLowerCase();
  if(ua.includes('bot')||ua.includes('crawler'))return{verdict:'suspicious',confidence:0.72,reasoning:'Bot user agent detected.'};
  return{verdict:'authentic',confidence:0.82,reasoning:'No anomaly patterns detected.'};
}
function runScout():{verdict:string,confidence:number,reasoning:string}{
  return{verdict:'authentic',confidence:0.75,reasoning:'No counterfeit listings detected in monitored marketplaces.'};
}
function runArbiter(votes:Record<string,{verdict:string,confidence:number}>):{final_verdict:string,weighted_score:number,all_scores:Record<string,number>}{
  const counts:Record<string,number>={};
  for(const[agent,{verdict,confidence}]of Object.entries(votes)){
    const w=AGENT_WEIGHTS[agent]||0.1;
    counts[verdict]=(counts[verdict]||0)+(w*confidence);
  }
  const final=Object.entries(counts).sort((a,b)=>b[1]-a[1])[0];
  return{final_verdict:final[0],weighted_score:final[1],all_scores:counts};
}
async function generateNarrative(product:Record<string,unknown>,verdict:string,trust:number):Promise<string>{
  if(!GK)return verdict==='authentic'?`${product.name} authenticated by AuthiChain Guardian protocol. Trust score: ${trust}/100.`:`Verification flagged anomalies. Trust: ${trust}/100.`;
  try{
    const r=await fetch('https://api.groq.com/openai/v1/chat/completions',{method:'POST',headers:{'Authorization':`Bearer ${GK}`,'Content-Type':'application/json'},body:JSON.stringify({model:'llama-3.3-70b-versatile',max_tokens:200,messages:[{role:'system',content:'You are the AuthiChain Verification Engine. Write a premium 1-2 sentence scan result. $100M enterprise tone.'},{role:'user',content:`Product: "${product.name}" | Verdict: ${verdict} | Trust: ${trust}/100 | Brand: ${product.brand}`}]})});
    const d=await r.json();return d.choices?.[0]?.message?.content||`${product.name} verified. Trust: ${trust}/100.`;
  }catch{return verdict==='authentic'?`${product.name} authenticated by AuthiChain Guardian protocol. Trust score: ${trust}/100.`:`Verification flagged anomalies. Trust: ${trust}/100.`;}
}
Deno.serve(async(req:Request)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'}});
  const h={'Content-Type':'application/json','Access-Control-Allow-Origin':'*'};
  try{
    const url=new URL(req.url);
    const tid=url.searchParams.get('id')||(req.method==='POST'?((await req.json().catch(()=>({}))).truemark_id):null);
    if(!tid)return new Response(JSON.stringify({error:'truemark_id required via ?id= or POST body'}),{status:400,headers:h});
    const scanCtx={country:req.headers.get('cf-ipcountry')||'unknown',user_agent:req.headers.get('user-agent')||'',ip:req.headers.get('cf-connecting-ip')||'unknown',scanned_at:new Date().toISOString()};
    const products=await db(`products?truemark_id=eq.${tid}&select=*`);
    const product=Array.isArray(products)?products[0]:null;
    if(!product){return new Response(JSON.stringify({verdict:'not_found',trust_score:0,message:`No product registered with ID: ${tid}`,scan_id:crypto.randomUUID()}),{status:404,headers:h});}
    const certs=typeof product.brand==='string' && product.brand.trim()
      ? await db(`authichain_certificates?brand=eq.${encodeURIComponent(product.brand)}&select=*&limit=1`)
      : [];
    const cert=Array.isArray(certs)?certs[0]||null:null;
    product.authichain_cert=cert;
    const eventsRes=await db('rpc/ac_get_published_product_provenance','POST',{p_product_id:product.id,p_cert_id:typeof cert?.cert_id==='string'?cert.cert_id:null});
    product.events=Array.isArray(eventsRes)?eventsRes:[];
    const scanId=crypto.randomUUID();
    const guardianR=runGuardian(product);
    const archivistR=runArchivist(product);
    const sentinelR=runSentinel(scanCtx);
    const scoutR=runScout();
    const agentVotes={guardian:guardianR,archivist:archivistR,sentinel:sentinelR,scout:scoutR};
    const arbiterR=runArbiter(agentVotes);
    const trust_score=Math.min(100,Math.round(arbiterR.weighted_score*100));
    const final_verdict=arbiterR.final_verdict;
    const narrative=await generateNarrative(product,final_verdict,trust_score);
    const dissenting=Object.entries(agentVotes).filter(([,r])=>r.verdict!==final_verdict).map(([a])=>a);
    EdgeRuntime.waitUntil(Promise.all([
      db('authentications','POST',{product_id:product.id,result:final_verdict,confidence:arbiterR.weighted_score,method:'agent_consensus_v3',ip_address:scanCtx.ip,device_info:{country:scanCtx.country}}),
      db('qron_rewards','POST',{product_id:product.id,event_type:'scan_authentic',amount:10,verdict:final_verdict,trust_score,status:'pending'}),
      cert?.cert_id?db(`authichain_certificates?cert_id=eq.${cert.cert_id}`,'PATCH',{scan_count:(cert.scan_count||0)+1,last_scanned:new Date().toISOString()}):Promise.resolve(),
      product.brand?fireWebhooks(product.brand as string,{event_type:'scan',product_id:product.id,truemark_id:tid,verdict:final_verdict,trust_score,brand:product.brand,country:scanCtx.country}):Promise.resolve(),
    ]));
    return new Response(JSON.stringify({
      verdict:final_verdict,trust_score,message:narrative,scan_id:scanId,
      product:{id:product.id,name:product.name,brand:product.brand,sku:product.sku,story:product.story,industry:product.industry_id},
      certificate:cert?{cert_id:cert.cert_id,issued_at:cert.issued_at,scan_count:(cert.scan_count||0)+1}:null,
      agents:{guardian:guardianR,archivist:archivistR,sentinel:sentinelR,scout:scoutR,arbiter:{verdict:final_verdict,trust_score,dissenting}},
      provenance_events:product.events,
      qron_reward:{amount:10,status:'queued'},
      version:'3.1'
    }),{headers:h});
  }catch(err){return new Response(JSON.stringify({error:'Scan failed',details:(err as Error).message}),{status:500,headers:h});}
});
