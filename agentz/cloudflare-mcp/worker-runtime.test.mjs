import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import worker from "./worker.mjs";

const token="unit-dispatch-secret";
const memoryKV = () => {
 const data=new Map();
 return {
  async put(key,value){data.set(key,value);},
  async get(key){return data.get(key)??null;},
  async list({prefix=""}={}){return {keys:[...data.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name}))};},
  data,
 };
};
const env={
 AGENTZ_DISPATCH_TOKEN:token,AGENTZ_MCP_TOKEN:"different-mcp-secret",
 AUTHICHAIN_TRUST_STORE:memoryKV(),
 AUTHICHAIN_NEGOTIATION_EVIDENCE:memoryKV(),
};
const request=(path,auth,header="authichain-automation")=>new Request("https://agentz.internal"+path,{method:"POST",headers:{"authorization":auth?"Bearer "+auth:"","x-agentz-dispatch":header}});
test("internal dispatch rejects missing token",async()=>{
 assert.equal((await worker.fetch(request("/internal/cron"),env)).status,401);
});
test("internal dispatch rejects MCP client credential",async()=>{
 assert.equal((await worker.fetch(request("/internal/cron",env.AGENTZ_MCP_TOKEN),env)).status,401);
});
test("internal dispatch rejects unauthorized dispatcher",async()=>{
 assert.equal((await worker.fetch(request("/internal/cron",token,"unknown"),env)).status,403);
});
test("authorized dispatcher cannot execute without D1",async()=>{
 const r=await worker.fetch(request("/internal/cron",token),env);
 assert.equal(r.status,200);
 assert.deepEqual(await r.json(),{service:"agentz-mcp-edge",processed:0,reason:"D1 not configured"});
});
test("MCP endpoint denies dispatcher credential",async()=>{
 assert.equal((await worker.fetch(request("/mcp",token),env)).status,401);
});
test("MCP tool list is authenticated",async()=>{
 const r=await worker.fetch(new Request("https://agentz.internal/mcp",{method:"POST",headers:{authorization:"Bearer "+env.AGENTZ_MCP_TOKEN},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})}),env);
 assert.equal(r.status,200);
 const payload=await r.json();
 assert.ok(payload.result.tools.some(t=>t.name==="agentz_enqueue_probe"));
 assert.ok(payload.result.tools.some(t=>t.name==="agentz_memory_recent"));
 assert.ok(!payload.result.tools.some(t=>t.name==="agentz_public_fetch"));
});


import {requestAuthichainQuote} from "./worker.mjs";

const quoteBody = {
 status:"non_binding_quote",service:"verify_record",mode:"quote_only",currency:"USD",
 max_budget_usd:0,price_usd:0,price_status:"free",binding:false,accepted:false,
 payment_authorized:false,settled:false,side_effects:false,next_action:"call_named_tool_separately"
};
const upstreamEnvelope = (quote=quoteBody,id="agentz-authichain-quote-1") => ({
 jsonrpc:"2.0",id,result:{content:[{type:"text",text:JSON.stringify(quote)}]}
});
const mcpRequest = (id,params={}) => new Request("https://agentz.internal/mcp",{
 method:"POST",headers:{authorization:"Bearer "+env.AGENTZ_MCP_TOKEN,"content-type":"application/json"},
 body:JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params})
});

test("tool catalog exposes only a no-argument fixed AuthiChain quote operation",async()=>{
 const r=await worker.fetch(new Request("https://agentz.internal/mcp",{
  method:"POST",headers:{authorization:"Bearer "+env.AGENTZ_MCP_TOKEN},
  body:JSON.stringify({jsonrpc:"2.0",id:10,method:"tools/list"})
 }),env);
 assert.equal(r.status,200);
 const payload=await r.json();
 const tool=payload.result.tools.find(t=>t.name==="authichain_negotiate");
 assert.ok(tool);
 assert.deepEqual(tool.inputSchema,{type:"object",properties:{},additionalProperties:false});
 assert.match(tool.description,/zero-budget/i);
});

test("fixed quote client sends exact zero-budget request without credentials",async()=>{
 let seen;
 const result=await requestAuthichainQuote(async(url,options)=>{
  seen={url,options,body:JSON.parse(options.body)};
  return new Response(JSON.stringify(upstreamEnvelope()),{status:200,headers:{"content-type":"application/json"}});
 },env);
 assert.equal(seen.url,"https://authichain.com/mcp");
 assert.equal(seen.options.method,"POST");
 assert.equal(seen.options.redirect,"error");
 assert.deepEqual(seen.body,{
  jsonrpc:"2.0",id:"agentz-authichain-quote-1",method:"tools/call",
  params:{name:"negotiate",arguments:{service:"verify_record",mode:"quote_only",max_budget_usd:0}}
 });
 assert.equal(seen.options.headers.authorization,undefined);
 assert.equal(result.ok,true);
 assert.equal(result.quote.price_usd,0);
 assert.equal(result.quote.payment_authorized,false);
 assert.equal(result.quote.settled,false);
});

test("quote client rejects a mismatched JSON-RPC response id",async()=>{
 const result=await requestAuthichainQuote(async()=>new Response(JSON.stringify(upstreamEnvelope(quoteBody,"wrong-id")),{status:200}),env);
 assert.equal(result.ok,false);
 assert.equal(result.error,"upstream_jsonrpc_id_mismatch");
 assert.equal(result.upstream_status,200);
});

test("quote client rejects any paid, binding, or side-effect response",async()=>{
 const unsafe={...quoteBody,payment_authorized:true};
 const result=await requestAuthichainQuote(async()=>new Response(JSON.stringify(upstreamEnvelope(unsafe)),{status:200}),env);
 assert.equal(result.ok,false);
 assert.equal(result.error,"upstream_quote_invariant_failed");
 assert.equal(result.upstream_status,200);
});

test("quote client rejects upstream HTTP errors without parsing a quote",async()=>{
 const result=await requestAuthichainQuote(async()=>new Response("unavailable",{status:503}),env);
 assert.equal(result.ok,false);
 assert.equal(result.error,"upstream_http_error");
 assert.equal(result.upstream_status,503);
});

test("quote client parses a Streamable HTTP SSE data event",async()=>{
 const body="event: message\ndata: "+JSON.stringify(upstreamEnvelope())+"\n\n";
 const result=await requestAuthichainQuote(async()=>new Response(body,{status:200,headers:{"content-type":"text/event-stream"}}),env);
 assert.equal(result.ok,true);
 assert.equal(result.quote.status,"non_binding_quote");
});

test("MCP tool call invokes exactly one fixed quote and returns its result",async()=>{
 const originalFetch=globalThis.fetch;
 let calls=0;
 globalThis.fetch=async(url,options)=>{
  calls++;
  assert.equal(url,"https://authichain.com/mcp");
  assert.equal(JSON.parse(options.body).params.arguments.max_budget_usd,0);
  return new Response(JSON.stringify(upstreamEnvelope()),{status:200});
 };
 try{
  const r=await worker.fetch(mcpRequest(11,{name:"authichain_negotiate",arguments:{}}),env);
  assert.equal(r.status,200);
  const payload=await r.json();
  assert.equal(payload.id,11);
  assert.equal(payload.result.isError,false);
  assert.equal(JSON.parse(payload.result.content[0].text).quote.price_usd,0);
  assert.equal(calls,1);
 }finally{globalThis.fetch=originalFetch;}
});

test("MCP tool rejects caller-controlled negotiation arguments before network access",async()=>{
 const originalFetch=globalThis.fetch;
 let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error("must not fetch");};
 try{
  const r=await worker.fetch(mcpRequest(12,{name:"authichain_negotiate",arguments:{service:"verify",max_budget_usd:100}}),env);
  assert.equal(r.status,200);
  const payload=await r.json();
  assert.equal(payload.error.code,-32602);
  assert.equal(calls,0);
 }finally{globalThis.fetch=originalFetch;}
});

test("unauthenticated MCP requests cannot trigger AuthiChain negotiation",async()=>{
 const originalFetch=globalThis.fetch;
 let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error("must not fetch");};
 try{
  const r=await worker.fetch(new Request("https://agentz.internal/mcp",{
   method:"POST",body:JSON.stringify({jsonrpc:"2.0",id:13,method:"tools/call",params:{name:"authichain_negotiate",arguments:{}}})
  }),env);
  assert.equal(r.status,401);
  assert.equal(calls,0);
 }finally{globalThis.fetch=originalFetch;}
});


import {resolveTrustedIssuerKey,trustAnchorKeyName} from "./trust-store.mjs";

const sampleAnchor = (overrides={}) => ({
 version:1,issuer:"https://issuer.example",key_id:"issuer-key-01",algorithm:"EdDSA",status:"active",
 public_key_jwk:{kty:"OKP",crv:"Ed25519",x:"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",kid:"issuer-key-01",use:"sig",key_ops:["verify"]},
 provenance:{source:"independently-reviewed-published-key",reviewed_at:"2026-12-24T00:00:00.000Z"},
 ...overrides
});

test("independent trust store is a distinct KV binding, not either access token",async()=>{
 assert.notEqual("AUTHICHAIN_TRUST_STORE","AGENTZ_MCP_TOKEN");
 assert.notEqual("AUTHICHAIN_TRUST_STORE","AGENTZ_DISPATCH_TOKEN");
 assert.equal((await resolveTrustedIssuerKey(env,{issuer:"https://issuer.example",keyId:"issuer-key-01"})).reason,"trust_store_not_configured");
});

test("trust resolver accepts only an active matching public issuer key",async()=>{
 const record=sampleAnchor();
 const kv={get:async key=>{assert.equal(key,trustAnchorKeyName(record.issuer,record.key_id));return JSON.stringify(record);}};
 const result=await resolveTrustedIssuerKey({AUTHICHAIN_TRUST_STORE:kv},{issuer:record.issuer,keyId:record.key_id});
 assert.equal(result.trusted,false);
 assert.equal(result.reason,"trust_anchor_provenance_not_cryptographically_authenticated");
 assert.equal(result.algorithm,"EdDSA");
 assert.deepEqual(result.public_key_jwk,record.public_key_jwk);
 assert.equal(JSON.stringify(result).includes('"d"'),false);
});

test("trust resolver fails closed for unknown, revoked, and expired issuer keys",async()=>{
 const base=sampleAnchor();
 const kvFor=record=>({get:async()=>JSON.stringify(record)});
 assert.equal((await resolveTrustedIssuerKey({AUTHICHAIN_TRUST_STORE:{get:async()=>null}},{issuer:base.issuer,keyId:base.key_id})).reason,"unknown_issuer_key");
 assert.equal((await resolveTrustedIssuerKey({AUTHICHAIN_TRUST_STORE:kvFor({...base,status:"revoked"})},{issuer:base.issuer,keyId:base.key_id})).reason,"key_revoked");
 assert.equal((await resolveTrustedIssuerKey({AUTHICHAIN_TRUST_STORE:kvFor({...base,expires_at:"2020-01-01T00:00:00.000Z"})},{issuer:base.issuer,keyId:base.key_id})).reason,"key_expired");
});

test("trust resolver rejects private key material and mismatched identity",async()=>{
 const base=sampleAnchor();
 const privateKey={...base,public_key_jwk:{...base.public_key_jwk,d:"PRIVATE"}};
 const mismatch={...base,key_id:"other"};
 for(const record of [privateKey,mismatch]){
  const result=await resolveTrustedIssuerKey({AUTHICHAIN_TRUST_STORE:{get:async()=>JSON.stringify(record)}},{issuer:base.issuer,keyId:base.key_id});
  assert.equal(result.trusted,false);
 }
});

test("trust resolver fails closed when trust store is unavailable or record malformed",async()=>{
 const base=sampleAnchor();
 assert.equal((await resolveTrustedIssuerKey({AUTHICHAIN_TRUST_STORE:{get:async()=>{throw Error("offline");}}},{issuer:base.issuer,keyId:base.key_id})).reason,"trust_store_unavailable");
 assert.equal((await resolveTrustedIssuerKey({AUTHICHAIN_TRUST_STORE:{get:async()=>"not-json"}},{issuer:base.issuer,keyId:base.key_id})).reason,"invalid_trust_record");
});


test("acceptance artifact preserves exact JSON-RPC wire payloads, timestamps, IDs, hashes and trust snapshot",async()=>{
 const evidenceStore=memoryKV();
 const trustStore=memoryKV();
 const acceptanceEnv={AUTHICHAIN_NEGOTIATION_EVIDENCE:evidenceStore,AUTHICHAIN_TRUST_STORE:trustStore};
 const rawResponse=JSON.stringify(upstreamEnvelope());
 const result=await requestAuthichainQuote(async(url,options)=>{
  assert.equal(url,"https://authichain.com/mcp");
  assert.equal(options.headers.authorization,undefined);
  return new Response(rawResponse,{status:200,headers:{"content-type":"application/json"}});
 },acceptanceEnv);
 assert.equal(result.ok,true);
 assert.equal(result.raw_jsonrpc_response,rawResponse);
 const requestObject=JSON.parse(result.raw_jsonrpc_request);
 const responseObject=JSON.parse(result.raw_jsonrpc_response);
 assert.equal(requestObject.id,result.request_id);
 assert.equal(responseObject.id,result.response_id);
 assert.equal(result.request_id,result.response_id);
 assert.ok(!Number.isNaN(Date.parse(result.request_started_at)));
 assert.ok(!Number.isNaN(Date.parse(result.response_received_at)));
 assert.equal(result.request_sha256,createHash("sha256").update(result.raw_jsonrpc_request).digest("hex"));
 assert.equal(result.response_sha256,createHash("sha256").update(result.raw_jsonrpc_response).digest("hex"));
 assert.match(result.trust_configuration_version,/^sha256:[a-f0-9]{64}$/);
 assert.equal(result.trust_configuration_status,"HOLD_EMPTY_TRUST_STORE");
 assert.equal(result.cryptographic_verification_status,"HOLD_NO_AUTHENTICATED_ISSUER_KEY");
 const stored=await evidenceStore.get(result.evidence_artifact.key);
 assert.ok(stored);
 const record=JSON.parse(stored);
 assert.equal(record.raw_jsonrpc_request,result.raw_jsonrpc_request);
 assert.equal(record.raw_jsonrpc_response,result.raw_jsonrpc_response);
 assert.equal(record.request_sha256,result.request_sha256);
 assert.equal(record.response_sha256,result.response_sha256);
 assert.equal(record.trust_configuration_version,result.trust_configuration_version);
 assert.equal(record.request_id,result.request_id);
 assert.equal(record.response_id,result.response_id);
 assert.equal(record.negotiation_status,"PASS_QUOTE_ONLY");
 assert.equal(JSON.stringify(result).includes("unit-dispatch-secret"),false);
 assert.equal(JSON.stringify(result).includes("different-mcp-secret"),false);
});

test("acceptance run fails closed when raw evidence cannot be persisted",async()=>{
 const noEvidenceEnv={AUTHICHAIN_TRUST_STORE:memoryKV()};
 const result=await requestAuthichainQuote(async()=>new Response(JSON.stringify(upstreamEnvelope()),{status:200}),noEvidenceEnv);
 assert.equal(result.ok,false);
 assert.equal(result.error,"evidence_persistence_failed");
});
