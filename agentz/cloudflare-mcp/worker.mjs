import {enqueue,recent,runQueue} from "./memory.mjs";

/**
 * AgentZ MCP edge gateway.
 * - Per-client bearer tokens are stored as SHA-256 hashes in AGENTZ_MCP_CLIENTS.
 * - Each client has an explicit tool allowlist; removing/revoking an entry
 *   immediately denies that credential on subsequent requests.
 * - AGENTZ_DISPATCH_TOKEN is a separate credential for private scheduler calls.
 * - Persistent queue/memory tools remain disabled until a dedicated AgentZ D1
 *   is configured. The shared staging database is never an acceptable fallback.
 */
const TOOLS = [
  {
    name:"agentz_public_probe",
    description:"Perform one bounded read-only GET against the allowlisted AuthiChain GitHub repository.",
    inputSchema:{
      type:"object",
      properties:{target:{type:"string",description:"HTTPS URL under github.com/undone0603/authichain-unified."}},
      required:["target"],
      additionalProperties:false
    }
  },
  {
    name:"agentz_readiness",
    description:"Report public gateway, authentication, private-dispatch and persistence readiness.",
    inputSchema:{type:"object",properties:{},additionalProperties:false}
  },
  {
    name:"agentz_enqueue_probe",
    description:"Queue a bounded public GitHub repository inspection (requires a dedicated AgentZ D1 database).",
    inputSchema:{
      type:"object",
      properties:{target:{type:"string"},priority:{type:"integer"},idempotency_key:{type:"string",minLength:8,maxLength:128}},
      required:["target"],
      additionalProperties:false
    },
    requiresD1:true
  },
  {
    name:"agentz_memory_recent",
    description:"Read recent AgentZ task outcomes and learned observations (requires a dedicated AgentZ D1 database).",
    inputSchema:{type:"object",properties:{limit:{type:"integer"}},additionalProperties:false},
    requiresD1:true
  }
];

const TOOL_NAMES = new Set(TOOLS.map(tool => tool.name));
const D1_TOOLS = new Set(["agentz_enqueue_probe","agentz_memory_recent"]);
const json=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
const safe=(value,max=180)=>String(value??"").replace(/[\r\n\t]/g," ").slice(0,max);

function audit(event, fields={}) {
  // Never log bearer tokens, hashes, client secrets, request bodies or customer data.
  console.log(JSON.stringify({
    event:"agentz_mcp_audit",
    timestamp:new Date().toISOString(),
    action:event,
    ...fields
  }));
}

function constantTimeTextEqual(a,b) {
  if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length) return false;
  let diff=0;
  for(let i=0;i<a.length;i++) diff |= a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}

async function digestToken(token) {
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
}

function readClientRegistry(env) {
  if(typeof env.AGENTZ_MCP_CLIENTS!=="string"||!env.AGENTZ_MCP_CLIENTS.trim()) {
    throw new Error("per-client registry not configured");
  }
  let registry;
  try { registry=JSON.parse(env.AGENTZ_MCP_CLIENTS); }
  catch { throw new Error("per-client registry is invalid JSON"); }
  if(!Array.isArray(registry)||registry.length<1||registry.length>128) {
    throw new Error("per-client registry must contain 1-128 entries");
  }
  const ids=new Set(), hashes=new Set();
  for(const client of registry) {
    if(!client||typeof client.id!=="string"||!/^[A-Za-z0-9._-]{1,64}$/.test(client.id)) {
      throw new Error("invalid client id in registry");
    }
    if(typeof client.token_hash!=="string"||!/^[a-f0-9]{64}$/.test(client.token_hash)) {
      throw new Error("invalid token hash in registry");
    }
    if(ids.has(client.id)||hashes.has(client.token_hash)) {
      throw new Error("duplicate client id or token hash in registry");
    }
    if(!Array.isArray(client.allowed_tools)||client.allowed_tools.some(name=>!TOOL_NAMES.has(name))) {
      throw new Error("invalid tool allowlist in registry");
    }
    if(client.revoked!==undefined&&typeof client.revoked!=="boolean") {
      throw new Error("invalid revoked flag in registry");
    }
    ids.add(client.id);
    hashes.add(client.token_hash);
  }
  return registry;
}

async function authenticateClient(request,env) {
  const authorization=request.headers.get("authorization")||"";
  const match=authorization.match(/^Bearer\s+(.+)$/i);
  if(!match) return {ok:false,status:401,reason:"missing bearer"};
  const token=match[1].trim();
  if(!token) return {ok:false,status:401,reason:"empty bearer"};
  let registry;
  try { registry=readClientRegistry(env); }
  catch(error) { return {ok:false,status:503,reason:safe(error.message)}; }
  const hash=await digestToken(token);
  const client=registry.find(item=>constantTimeTextEqual(item.token_hash,hash));
  if(!client||client.revoked===true) {
    return {ok:false,status:401,reason:client?.revoked===true?"revoked client":"unknown client"};
  }
  const allowedTools=client.allowed_tools.filter(name=>!D1_TOOLS.has(name)||!!env.AGENTZ_DB);
  return {ok:true,clientId:client.id,allowedTools};
}

function validTarget(value) {
  if(typeof value!=="string"||value.length>1024) throw new Error("invalid target");
  const url=new URL(value);
  if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash||
     url.hostname!=="github.com"||!/^\/undone0603\/authichain-unified(?:\/|$)/.test(url.pathname)) {
    throw new Error("target not allowlisted");
  }
  return url.toString();
}

async function publicProbe(target,fetchImpl=fetch) {
  const url=validTarget(target);
  const response=await fetchImpl(url,{
    method:"GET",
    redirect:"manual",
    signal:AbortSignal.timeout(8000),
    headers:{accept:"text/html"}
  });
  if(response.body) await response.body.cancel();
  if(response.status>=300&&response.status<400) throw new Error("redirect refused");
  if(!response.ok) throw new Error("HTTP "+response.status);
  return {target:url,http_status:response.status,ok:true,read_only:true};
}

export default {
 async scheduled(event,env,ctx) {
  ctx.waitUntil(runQueue(env,3).then(result=>{
    audit("scheduled_queue",{
      outcome:env.AGENTZ_DB?"completed":"disabled",
      processed:result?.processed??0,
      reason:env.AGENTZ_DB?undefined:"dedicated AgentZ D1 not configured"
    });
  }).catch(error=>{
    audit("scheduled_queue",{outcome:"error",error:safe(error?.message)});
  }));
 },
 async fetch(request,env) {
  const url=new URL(request.url);

  if(request.method==="GET"&&url.pathname==="/health") {
    let registryReady=false;
    try { readClientRegistry(env); registryReady=true; } catch {}
    const payload={
      service:"agentz-mcp-edge",
      status:registryReady?"up":"not_configured",
      authenticated_tools:true,
      authentication:"per-client-bearer",
      client_registry_ready:registryReady,
      durable_memory:!!env.AGENTZ_DB,
      private_dispatch_token_present:!!env.AGENTZ_DISPATCH_TOKEN
    };
    return json(payload,registryReady?200:503);
  }

  if(request.method==="POST"&&url.pathname==="/internal/cron") {
    if(!env.AGENTZ_DISPATCH_TOKEN) {
      audit("private_dispatch",{outcome:"denied",reason:"not configured"});
      return json({error:"not configured"},503);
    }
    const bearer=(request.headers.get("authorization")||"").replace(/^Bearer /i,"");
    if(!bearer||!(await constantTimeSecretEqual(bearer,env.AGENTZ_DISPATCH_TOKEN))) {
      audit("private_dispatch",{outcome:"denied",reason:"invalid dispatch credential"});
      return json({error:"unauthorized"},401);
    }
    if(request.headers.get("x-agentz-dispatch")!=="authichain-automation") {
      audit("private_dispatch",{outcome:"denied",reason:"invalid dispatcher"});
      return json({error:"invalid dispatcher"},403);
    }
    const execution=await runQueue(env,3);
    audit("private_dispatch",{outcome:"accepted",processed:execution?.processed??0,database_ready:!!env.AGENTZ_DB});
    return json({service:"agentz-mcp-edge",...execution});
  }

  if(request.method!=="POST"||url.pathname!=="/mcp") return json({error:"not found"},404);

  const auth=await authenticateClient(request,env);
  if(!auth.ok) {
    audit("authentication",{outcome:"denied",reason:auth.reason});
    return json({error:auth.status===503?"authentication not configured":"unauthorized"},auth.status);
  }

  let call;
  try { call=await request.json(); }
  catch {
    audit("json_rpc",{client_id:auth.clientId,outcome:"invalid_json"});
    return json({error:"invalid JSON"},400);
  }

  if(call?.jsonrpc!=="2.0"||typeof call.method!=="string") {
    audit("json_rpc",{client_id:auth.clientId,outcome:"invalid_request"});
    return json({error:"invalid JSON-RPC"},400);
  }

  const result=value=>json({jsonrpc:"2.0",id:call.id??null,result:value});
  const error=(code,message)=>json({jsonrpc:"2.0",id:call.id??null,error:{code,message}});

  if(call.method==="initialize") {
    audit("initialize",{client_id:auth.clientId,outcome:"success"});
    return result({
      protocolVersion:"2025-06-18",
      capabilities:{tools:{listChanged:false}},
      serverInfo:{name:"agentz-cloudflare-edge",version:"0.2.0"}
    });
  }

  if(call.method==="notifications/initialized") {
    audit("initialized",{client_id:auth.clientId,outcome:"success"});
    return new Response(null,{status:202});
  }

  if(call.method==="tools/list") {
    const tools=TOOLS.filter(tool=>auth.allowedTools.includes(tool.name)&&(!tool.requiresD1||!!env.AGENTZ_DB))
      .map(({requiresD1,...tool})=>tool);
    audit("tools_list",{client_id:auth.clientId,outcome:"success",tool_count:tools.length});
    return result({tools});
  }

  if(call.method!=="tools/call") {
    audit("json_rpc_method",{client_id:auth.clientId,outcome:"denied",method:safe(call.method)});
    return error(-32601,"method not found");
  }

  const name=call.params?.name;
  if(typeof name!=="string"||!auth.allowedTools.includes(name)||!TOOLS.some(tool=>tool.name===name)) {
    audit("tool_call",{client_id:auth.clientId,tool:safe(name),outcome:"denied"});
    return error(-32601,"tool not available for this client");
  }
  if(D1_TOOLS.has(name)&&!env.AGENTZ_DB) {
    audit("tool_call",{client_id:auth.clientId,tool:name,outcome:"unavailable",reason:"dedicated AgentZ D1 not configured"});
    return error(-32000,"dedicated AgentZ D1 not configured; persistent memory and queue tools are held");
  }

  try {
    let value;
    if(name==="agentz_public_probe") {
      value=await publicProbe(call.params?.arguments?.target);
    } else if(name==="agentz_enqueue_probe") {
      value=await enqueue(env,call.params?.arguments);
    } else if(name==="agentz_memory_recent") {
      value=await recent(env,call.params?.arguments);
    } else if(name==="agentz_readiness") {
      value={
        cloudflare_edge:true,
        per_client_authentication:true,
        client_revocation:"remove or mark the client revoked in AGENTZ_MCP_CLIENTS",
        tool_allowlists:true,
        audit_logging:"structured Workers Logs",
        durable_memory:!!env.AGENTZ_DB,
        private_dispatch_token_present:!!env.AGENTZ_DISPATCH_TOKEN,
        browser_inspect:false,
        code_write:false,
        production_dispatch:false
      };
    } else {
      return error(-32602,"unknown tool");
    }
    audit("tool_call",{client_id:auth.clientId,tool:name,outcome:"success"});
    return result({content:[{type:"text",text:JSON.stringify(value)}]});
  } catch(e) {
    audit("tool_call",{client_id:auth.clientId,tool:name,outcome:"error",error:safe(e?.message)});
    return error(-32000,safe(e?.message));
  }
 }
};

async function constantTimeSecretEqual(a,b) {
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode("agentz-mcp-dispatch-auth"),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const [x,y]=await Promise.all([
    crypto.subtle.sign("HMAC",key,enc.encode(a)),
    crypto.subtle.sign("HMAC",key,enc.encode(b))
  ]);
  const aa=new Uint8Array(x),bb=new Uint8Array(y);
  let diff=0;
  for(let i=0;i<aa.length;i++) diff|=aa[i]^bb[i];
  return diff===0;
}
