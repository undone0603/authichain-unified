import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import worker from "./worker.mjs";

const dispatchToken="unit-dispatch-secret";
const ownerToken="unit-owner-client-secret";
const limitedToken="unit-readiness-client-secret";
const hash=value=>createHash("sha256").update(value).digest("hex");
const registry=JSON.stringify([
  {id:"owner",token_hash:hash(ownerToken),allowed_tools:["agentz_public_probe","agentz_readiness"]},
  {id:"readiness-only",token_hash:hash(limitedToken),allowed_tools:["agentz_readiness"]},
  {id:"revoked-client",token_hash:hash("revoked-client-secret"),allowed_tools:["agentz_readiness"],revoked:true}
]);
const env={
  AGENTZ_DISPATCH_TOKEN:dispatchToken,
  AGENTZ_MCP_CLIENTS:registry,
  // The legacy shared token must never authorize calls after per-client auth ships.
  AGENTZ_MCP_TOKEN:"legacy-shared-token"
};
const post=(path,token,body,extra={})=>new Request("https://agentz.internal"+path,{
  method:"POST",
  headers:{
    authorization:token?"Bearer "+token:"",
    "content-type":"application/json",
    ...extra
  },
  body:body===undefined?undefined:JSON.stringify(body)
});
const rpc=(method,params={},id=1)=>({jsonrpc:"2.0",id,method,params});
const toolsList=(token,environment=env)=>worker.fetch(post("/mcp",token,rpc("tools/list")),environment);
const toolsCall=(token,name,args={},environment=env)=>worker.fetch(
  post("/mcp",token,rpc("tools/call",{name,arguments:args}),environment)
);

test("MCP denies requests without a per-client bearer token",async()=>{
  const r=await toolsList(null);
  assert.equal(r.status,401);
});

test("legacy shared MCP token is not accepted as a client identity",async()=>{
  const r=await toolsList("legacy-shared-token");
  assert.equal(r.status,401);
});

test("missing client registry fails closed instead of accepting a shared token",async()=>{
  const r=await toolsList(ownerToken,{AGENTZ_MCP_TOKEN:"legacy-shared-token"});
  assert.equal(r.status,503);
});

test("each client receives only its explicitly allowed tools",async()=>{
  const owner=await (await toolsList(ownerToken)).json();
  assert.equal(owner.result.tools.length,2);
  assert.deepEqual(owner.result.tools.map(t=>t.name).sort(),["agentz_public_probe","agentz_readiness"]);
  const limited=await (await toolsList(limitedToken)).json();
  assert.deepEqual(limited.result.tools.map(t=>t.name),["agentz_readiness"]);
});

test("revoked and unknown clients are denied",async()=>{
  assert.equal((await toolsList("revoked-client-secret")).status,401);
  assert.equal((await toolsList("not-a-client-token")).status,401);
});

test("a client cannot call a tool outside its individual allowlist",async()=>{
  const r=await toolsCall(limitedToken,"agentz_public_probe",{target:"https://github.com/undone0603/authichain-unified"});
  assert.equal(r.status,200);
  const payload=await r.json();
  assert.equal(payload.error.code,-32601);
});

test("persistent queue and memory tools are not advertised without dedicated D1",async()=>{
  const r=await toolsList(ownerToken);
  const payload=await r.json();
  const names=payload.result.tools.map(t=>t.name);
  assert.ok(!names.includes("agentz_enqueue_probe"));
  assert.ok(!names.includes("agentz_memory_recent"));
});

test("readiness returns the current stateless and per-client security posture",async()=>{
  const r=await toolsCall(ownerToken,"agentz_readiness");
  assert.equal(r.status,200);
  const payload=await r.json();
  const readiness=JSON.parse(payload.result.content[0].text);
  assert.equal(readiness.per_client_authentication,true);
  assert.equal(readiness.tool_allowlists,true);
  assert.equal(readiness.durable_memory,false);
  assert.equal(readiness.private_dispatch_token_present,true);
});

test("public probe rejects targets outside the exact allowlist before fetching",async()=>{
  const r=await toolsCall(ownerToken,"agentz_public_probe",{target:"https://example.com/"});
  const payload=await r.json();
  assert.equal(payload.error.code,-32000);
  assert.match(payload.error.message,/target not allowlisted/);
});

test("public probe executes a single bounded GET for an allowlisted repository",async()=>{
  const original=globalThis.fetch;
  let seen=null;
  globalThis.fetch=async(url,options)=>{
    seen={url:String(url),method:options.method,redirect:options.redirect};
    return new Response(null,{status:200});
  };
  try {
    const target="https://github.com/undone0603/authichain-unified";
    const r=await toolsCall(ownerToken,"agentz_public_probe",{target});
    const payload=await r.json();
    const value=JSON.parse(payload.result.content[0].text);
    assert.equal(seen.url,target);
    assert.equal(seen.method,"GET");
    assert.equal(seen.redirect,"manual");
    assert.equal(value.http_status,200);
    assert.equal(value.read_only,true);
  } finally {
    globalThis.fetch=original;
  }
});

test("private dispatch rejects missing token",async()=>{
  const r=await worker.fetch(post("/internal/cron",null,{}),env);
  assert.equal(r.status,401);
});

test("private dispatch rejects the MCP client credential",async()=>{
  const r=await worker.fetch(post("/internal/cron",ownerToken,{}),env);
  assert.equal(r.status,401);
});

test("private dispatch rejects an unauthorized dispatcher identity",async()=>{
  const r=await worker.fetch(post("/internal/cron",dispatchToken,{},{"x-agentz-dispatch":"unknown"}),env);
  assert.equal(r.status,403);
});

test("authorized private dispatch is safe while dedicated D1 is absent",async()=>{
  const r=await worker.fetch(post("/internal/cron",dispatchToken,{},{"x-agentz-dispatch":"authichain-automation"}),env);
  assert.equal(r.status,200);
  assert.deepEqual(await r.json(),{
    service:"agentz-mcp-edge",
    processed:0,
    reason:"D1 not configured"
  });
});

test("health explains the deliberate stateless persistence hold",async()=>{
  const r=await worker.fetch(new Request("https://agentz.internal/health"),env);
  assert.equal(r.status,200);
  const body=await r.json();
  assert.equal(body.status,"up");
  assert.equal(body.authentication,"per-client-bearer");
  assert.equal(body.durable_memory,false);
});

test("invalid client registry configuration fails closed",async()=>{
  const r=await toolsList(ownerToken,{AGENTZ_MCP_CLIENTS:"not-json"});
  assert.equal(r.status,503);
});
