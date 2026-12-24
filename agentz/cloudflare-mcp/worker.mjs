import {enqueue,recent,runQueue} from "./memory.mjs";
/** AgentZ Cloudflare edge MCP gateway, read-only foundation.
 * No secrets or privileged GitHub operations are exposed.
 * Configure AGENTZ_MCP_TOKEN as a Worker secret before deployment.
 */
const AUTHICHAIN_MCP_URL = "https://authichain.com/mcp";
const AUTHICHAIN_QUOTE_REQUEST = Object.freeze({
  jsonrpc: "2.0",
  id: "agentz-authichain-quote-1",
  method: "tools/call",
  params: {
    name: "negotiate",
    arguments: {
      service: "verify_record",
      mode: "quote_only",
      max_budget_usd: 0,
    },
  },
});
const TOOLS = [
  {name:"agentz_enqueue_probe",description:"Queue a bounded public GitHub repository inspection",inputSchema:{type:"object",properties:{target:{type:"string"},priority:{type:"integer"},idempotency_key:{type:"string",minLength:8,maxLength:128}},required:["target"],additionalProperties:false}},
  {name:"agentz_memory_recent",description:"Read recent task outcomes and learned observations",inputSchema:{type:"object",properties:{limit:{type:"integer"}},additionalProperties:false}},
  {name:"agentz_readiness",description:"Check the read-only AgentZ Cloudflare gateway",inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"authichain_negotiate",description:"Run one fixed, zero-budget, non-binding AuthiChain verify_record quote_only negotiation. No caller-controlled endpoint, service, budget, credentials, payment, or side effect.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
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
function parseUpstreamMcpBody(body, contentType) {
  if (contentType.includes("text/event-stream")) {
    const messages = body.split(/\r?\n\r?\n/).flatMap(event => {
      const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") return [];
      try { return [JSON.parse(data)]; } catch { return []; }
    });
    if (messages.length === 0) throw Error("upstream_invalid_sse");
    return messages[messages.length - 1];
  }
  try { return JSON.parse(body); } catch { throw Error("upstream_invalid_json"); }
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function trustConfigurationSnapshot(env) {
  const store = env?.AUTHICHAIN_TRUST_STORE;
  if (!store || typeof store.list !== "function" || typeof store.get !== "function") {
    return { version: "unavailable", record_count: null, status: "HOLD_TRUST_STORE_UNAVAILABLE" };
  }
  try {
    const listed = await store.list({ prefix: "authichain:issuer:", limit: 1000 });
    const entries = [];
    for (const item of (listed.keys || []).sort((a, b) => a.name.localeCompare(b.name))) {
      const value = await store.get(item.name);
      entries.push({ name: item.name, value_sha256: await sha256Hex(value ?? "") });
    }
    const canonical = JSON.stringify(entries);
    return {
      version: "sha256:" + await sha256Hex(canonical),
      record_count: entries.length,
      status: entries.length === 0 ? "HOLD_EMPTY_TRUST_STORE" : "HOLD_TRUST_ANCHORS_NOT_INDEPENDENTLY_AUTHENTICATED",
    };
  } catch {
    return { version: "unavailable", record_count: null, status: "HOLD_TRUST_STORE_UNAVAILABLE" };
  }
}
async function persistNegotiationEvidence(env, record) {
  const store = env?.AUTHICHAIN_NEGOTIATION_EVIDENCE;
  if (!store || typeof store.put !== "function" || typeof store.get !== "function") {
    throw Error("evidence_store_not_configured");
  }
  const serialized = JSON.stringify(record);
  const key = "authichain-negotiation/" + record.request_started_at.replace(/[^0-9TZ]/g, "-") + "-" + crypto.randomUUID();
  await store.put(key, serialized, { metadata: { schema: "authichain-agentz-negotiation-evidence/1", request_id: record.request_id } });
  const readBack = await store.get(key);
  if (readBack !== serialized) throw Error("evidence_store_readback_mismatch");
  return { key, sha256: await sha256Hex(serialized), bytes: new TextEncoder().encode(serialized).length };
}
/** Calls only the fixed public quote endpoint and preserves exact wire payloads. */
export async function requestAuthichainQuote(httpFetch = fetch, env = {}) {
  const requestStartedAt = new Date().toISOString();
  const rawRequest = JSON.stringify(AUTHICHAIN_QUOTE_REQUEST);
  const requestSha256 = await sha256Hex(rawRequest);
  const trust = await trustConfigurationSnapshot(env);
  let rawResponse = null;
  let responseReceivedAt = null;
  let responseSha256 = null;
  let upstreamStatus = null;
  let responseId = null;
  let parsed = null;
  let error = null;
  try {
    const response = await httpFetch(AUTHICHAIN_MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "accept": "application/json, text/event-stream" },
      body: rawRequest,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    upstreamStatus = response.status;
    rawResponse = await response.text();
    responseReceivedAt = new Date().toISOString();
    responseSha256 = await sha256Hex(rawResponse);
    if (!response.ok) {
      error = "upstream_http_error";
    } else {
      try {
        parsed = parseUpstreamMcpBody(rawResponse, response.headers.get("content-type") || "");
        responseId = parsed?.id ?? null;
      } catch (e) { error = e.message; }
    }
  } catch {
    responseReceivedAt = new Date().toISOString();
    error = "upstream_unreachable";
  }

  let quote = null;
  if (!error && (parsed?.jsonrpc !== "2.0" || parsed.id !== AUTHICHAIN_QUOTE_REQUEST.id)) error = "upstream_jsonrpc_id_mismatch";
  if (!error && (parsed.error || parsed.result?.isError === true)) error = "upstream_tool_error";
  if (!error) {
    const text = parsed.result?.content?.find(item => item?.type === "text")?.text;
    try { quote = JSON.parse(text || ""); } catch { error = "upstream_quote_unparseable"; }
  }
  if (!error) {
    const safeQuote =
      quote?.status === "non_binding_quote" &&
      quote?.service === "verify_record" &&
      quote?.mode === "quote_only" &&
      quote?.price_usd === 0 &&
      quote?.price_status === "free" &&
      quote?.binding === false &&
      quote?.accepted === false &&
      quote?.payment_authorized === false &&
      quote?.settled === false &&
      quote?.side_effects === false;
    if (!safeQuote) error = "upstream_quote_invariant_failed";
  }

  const record = {
    schema: "authichain-agentz-negotiation-evidence/1",
    request_started_at: requestStartedAt,
    response_received_at: responseReceivedAt,
    request_id: AUTHICHAIN_QUOTE_REQUEST.id,
    response_id: responseId,
    request_sha256: requestSha256,
    response_sha256: responseSha256,
    raw_jsonrpc_request: rawRequest,
    raw_jsonrpc_response: rawResponse,
    upstream_status: upstreamStatus,
    negotiation_status: error ? "FAIL" : "PASS_QUOTE_ONLY",
    cryptographic_verification_status: "HOLD_NO_AUTHENTICATED_ISSUER_KEY",
    trust_configuration_version: trust.version,
    trust_configuration_record_count: trust.record_count,
    trust_configuration_status: trust.status,
  };
  let evidence;
  try {
    evidence = await persistNegotiationEvidence(env, record);
  } catch {
    return {
      ok: false, error: "evidence_persistence_failed",
      request_id: record.request_id, request_sha256: requestSha256,
      response_id: responseId, response_sha256: responseSha256,
      trust_configuration_version: trust.version,
      trust_configuration_status: trust.status,
    };
  }
  return {
    ok: !error,
    ...(error ? { error } : {}),
    upstream_status: upstreamStatus,
    request_started_at: requestStartedAt,
    response_received_at: responseReceivedAt,
    request_id: record.request_id,
    response_id: responseId,
    request_sha256: requestSha256,
    response_sha256: responseSha256,
    raw_jsonrpc_request: rawRequest,
    raw_jsonrpc_response: rawResponse,
    trust_configuration_version: trust.version,
    trust_configuration_record_count: trust.record_count,
    trust_configuration_status: trust.status,
    cryptographic_verification_status: record.cryptographic_verification_status,
    evidence_artifact: evidence,
    quote: quote ? {
      status: quote.status, service: quote.service, mode: quote.mode, currency: quote.currency,
      price_usd: quote.price_usd, price_status: quote.price_status, binding: quote.binding,
      accepted: quote.accepted, payment_authorized: quote.payment_authorized,
      settled: quote.settled, side_effects: quote.side_effects, next_action: quote.next_action,
    } : null,
  };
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
  if(name==="authichain_negotiate"){
   const args=call.params?.arguments;
   if(args!==undefined&&(!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).length!==0))return error(-32602,"authichain_negotiate accepts no arguments");
   const outcome=await requestAuthichainQuote(fetch,env);
   return result({isError:!outcome.ok,content:[{type:"text",text:JSON.stringify(outcome)}]});
  }
  if(name==="agentz_enqueue_probe"||name==="agentz_memory_recent"){
   try {const value=name==="agentz_enqueue_probe"?await enqueue(env,call.params?.arguments):await recent(env,call.params?.arguments);return result({content:[{type:"text",text:JSON.stringify(value)}]})}
   catch(e){return error(-32000,String(e.message).slice(0,200))}
  }
  if(name==="agentz_readiness")return result({content:[{type:"text",text:JSON.stringify({cloudflare_edge:true,durable_memory:!!env.AGENTZ_DB,browser_inspect:false,code_write:false,production_dispatch:false})}]});
  return error(-32602,"unknown tool");
 }
};
