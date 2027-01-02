import {enqueue,recent,runQueue} from "./memory.mjs";
/** AgentZ Cloudflare edge MCP gateway, read-only foundation.
 * No secrets or privileged GitHub operations are exposed.
 * Configure AGENTZ_MCP_TOKEN as a Worker secret before deployment.
 */
const APPVEYOR_MCP_URL = "https://authichain-appveyor-mcp-bridge.undone-k.workers.dev/mcp";
const TOOLS = [
  {name:"appveyor_project_status",description:"Read the public AppVeyor project and latest build status (read-only)",inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"appveyor_build_log",description:"Read a public AppVeyor build job log (read-only; maximum 64 KiB)",inputSchema:{type:"object",properties:{jobId:{type:"string",minLength:1,maxLength:64,pattern:"^[A-Za-z0-9_-]+$"}},required:["jobId"],additionalProperties:false}},
  {name:"agentz_enqueue_probe",description:"Queue a bounded public GitHub repository inspection",inputSchema:{type:"object",properties:{target:{type:"string"},priority:{type:"integer"},idempotency_key:{type:"string",minLength:8,maxLength:128}},required:["target"],additionalProperties:false}},
  {name:"agentz_memory_recent",description:"Read recent task outcomes and learned observations",inputSchema:{type:"object",properties:{limit:{type:"integer"}},additionalProperties:false}},
  {name:"agentz_readiness",description:"Check the read-only AgentZ Cloudflare gateway",inputSchema:{type:"object",properties:{},additionalProperties:false}},
];
const json=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
async function equalSecret(a,b){
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode("agentz-mcp-auth"),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const [x,y]=await Promise.all([crypto.subtle.sign("HMAC",key,enc.encode(a)),crypto.subtle.sign("HMAC",key,enc.encode(b))]);
  const aa=new Uint8Array(x),bb=new Uint8Array(y);let diff=0;
  for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];
  return diff===0;
}
async function callAppveyorTool(env,name,args={}){
 if(!env.APPVEYOR_MCP_TOKEN)return {content:[{type:"text",text:"AppVeyor bridge credential is not configured"}],isError:true};
 const requestId="agentz-appveyor";
 const response=await fetch(APPVEYOR_MCP_URL,{method:"POST",headers:{Authorization:"Bearer "+env.APPVEYOR_MCP_TOKEN,"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:requestId,method:"tools/call",params:{name,arguments:args}}),signal:AbortSignal.timeout(20000),redirect:"error"});
 if(!response.ok){await response.body?.cancel();return {content:[{type:"text",text:"AppVeyor bridge request failed (HTTP "+response.status+")"}],isError:true};}
 const reader=response.body?.getReader();if(!reader)return {content:[{type:"text",text:"AppVeyor bridge returned an empty response"}],isError:true};
 const chunks=[];let size=0;while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>80000){await reader.cancel();return {content:[{type:"text",text:"AppVeyor bridge response exceeded the safe limit"}],isError:true};}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 let payload;try{payload=JSON.parse(new TextDecoder().decode(bytes));}catch{return {content:[{type:"text",text:"AppVeyor bridge returned invalid JSON"}],isError:true};}
 if(payload?.jsonrpc!=="2.0"||payload?.id!==requestId||!payload?.result||typeof payload.result!=="object")return {content:[{type:"text",text:"AppVeyor bridge returned an invalid MCP response"}],isError:true};
 return payload.result;
}
export default {
 async scheduled(event,env,ctx){ctx.waitUntil(runQueue(env,3));},
 async fetch(request,env){
  if(request.method==="POST"&&new URL(request.url).pathname==="/internal/cron"){
   if(!env.AGENTZ_DISPATCH_TOKEN)return json({error:"not configured"},503);
   const bearer=(request.headers.get("authorization")||"").replace(/^Bearer /i,"");
   if(!bearer||!(await equalSecret(bearer,env.AGENTZ_DISPATCH_TOKEN)))return json({error:"unauthorized"},401);
   if(request.headers.get("x-agentz-dispatch")!=="authichain-automation")return json({error:"invalid dispatcher"},403);
   const execution=await runQueue(env,3);
   return json({service:"agentz-mcp-edge",...execution});
  }
  if(request.method==="GET"&&new URL(request.url).pathname==="/health")return json({service:"agentz-mcp-edge",status:env.AGENTZ_DB?"up":"degraded",authenticated_tools:true,durable_memory:!!env.AGENTZ_DB},env.AGENTZ_DB?200:503);
  if(!env.AGENTZ_MCP_TOKEN)return json({error:"not configured"},503);
  const supplied=(request.headers.get("authorization")||"").replace(/^Bearer /i,"");
  if(!supplied||!(await equalSecret(supplied,env.AGENTZ_MCP_TOKEN)))return json({error:"unauthorized"},401);
  if(request.method!=="POST"||new URL(request.url).pathname!=="/mcp")return json({error:"not found"},404);
  let call;try{call=await request.json()}catch{return json({error:"invalid JSON"},400)}
  if(call?.jsonrpc!=="2.0"||typeof call.method!=="string")return json({error:"invalid JSON-RPC"},400);
  const result=(value)=>json({jsonrpc:"2.0",id:call.id??null,result:value});
  const error=(code,message)=>json({jsonrpc:"2.0",id:call.id??null,error:{code,message}});
  if(call.method==="initialize")return result({protocolVersion:"2025-03-26",capabilities:{tools:{}},serverInfo:{name:"agentz-cloudflare-edge",version:"0.1.0"}});
  if(call.method==="notifications/initialized")return new Response(null,{status:202});
  if(call.method==="tools/list")return result({tools:TOOLS});
  if(call.method!=="tools/call")return error(-32601,"method not found");
  const name=call.params?.name;
  if(name==="appveyor_project_status"||name==="appveyor_build_log"){
   const args=call.params?.arguments||{};
   if(name==="appveyor_build_log"&&(typeof args.jobId!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(args.jobId)))return result({content:[{type:"text",text:"jobId must be 1-64 alphanumeric, underscore or hyphen characters"}],isError:true});
   try{return result(await callAppveyorTool(env,name,args))}catch(e){return result({content:[{type:"text",text:"AppVeyor bridge unavailable: "+String(e.message||"request failed").slice(0,120)}],isError:true})}
  }
  if(name==="agentz_enqueue_probe"||name==="agentz_memory_recent"){
   try {const value=name==="agentz_enqueue_probe"?await enqueue(env,call.params?.arguments):await recent(env,call.params?.arguments);return result({content:[{type:"text",text:JSON.stringify(value)}]})}
   catch(e){return error(-32000,String(e.message).slice(0,200))}
  }
  if(name==="agentz_readiness")return result({content:[{type:"text",text:JSON.stringify({cloudflare_edge:true,durable_memory:!!env.AGENTZ_DB,browser_inspect:false,code_write:false,production_dispatch:false})}]});
  return error(-32602,"unknown tool");
 }
};
