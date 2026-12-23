import {enqueue,recent,runQueue} from "./memory.mjs";
/** AgentZ Cloudflare edge MCP gateway, read-only foundation.
 * No secrets or privileged GitHub operations are exposed.
 * Configure AGENTZ_MCP_TOKEN as a Worker secret before deployment.
 */
const TOOLS = [
  {name:"agentz_enqueue_probe",description:"Queue a bounded public GitHub inspection using an owner-signed one-use task grant, standing delegation, and AgentZ attestation",inputSchema:{type:"object",properties:{target:{type:"string"},priority:{type:"integer"},idempotency_key:{type:"string",minLength:8,maxLength:128},owner_envelope_jws:{type:"string",minLength:20,maxLength:20000},delegation_jws:{type:"string",minLength:20,maxLength:20000},agent_attestation_jws:{type:"string",minLength:20,maxLength:20000}},required:["target","owner_envelope_jws","delegation_jws","agent_attestation_jws"],additionalProperties:false}},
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
  if(request.method==="GET"&&new URL(request.url).pathname==="/health"){
   const brokerReady=!!(env.SI_BROKER_URL&&env.SI_BROKER_SERVICE_TOKEN&&env.SI_BROKER_PUBLIC_KEY_ED25519_B64);
   const agentKeyReady=!!(env.AGENTZ_AGENT_PRIVATE_KEY_ED25519_PKCS8_B64&&env.AGENTZ_AGENT_SUBJECT&&env.AGENTZ_AGENT_AUDIENCE);
   const ready=!!env.AGENTZ_DB&&brokerReady&&agentKeyReady;
   return json({service:"agentz-mcp-edge",status:ready?"configured":"degraded",authenticated_tools:true,durable_memory:!!env.AGENTZ_DB,broker_authorization_configured:brokerReady,agentz_signing_key_configured:agentKeyReady},ready?200:503);
  }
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
  if(name==="agentz_enqueue_probe"||name==="agentz_memory_recent"){
   try {const value=name==="agentz_enqueue_probe"?await enqueue(env,call.params?.arguments):await recent(env,call.params?.arguments);return result({content:[{type:"text",text:JSON.stringify(value)}]})}
   catch(e){return error(-32000,String(e.message).slice(0,200))}
  }
  if(name==="agentz_readiness")return result({content:[{type:"text",text:JSON.stringify({cloudflare_edge:true,durable_memory:!!env.AGENTZ_DB,broker_authorization_configured:!!(env.SI_BROKER_URL&&env.SI_BROKER_SERVICE_TOKEN&&env.SI_BROKER_PUBLIC_KEY_ED25519_B64),agentz_signing_key_configured:!!(env.AGENTZ_AGENT_PRIVATE_KEY_ED25519_PKCS8_B64&&env.AGENTZ_AGENT_SUBJECT&&env.AGENTZ_AGENT_AUDIENCE),browser_inspect:false,code_write:false,production_dispatch:false})}]});
  return error(-32602,"unknown tool");
 }
};
