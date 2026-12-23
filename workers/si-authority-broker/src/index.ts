import { PostgresAuthorityStore } from "./postgres.ts";
import { authorizeRequest, consumeDispatchRequest, recordDelegationRevocation } from "./service.ts";
import { BrokerDenied } from "./protocol.ts";
import { parseJsonPreservingNumbers } from "./protocol.ts";
import type { BrokerConfig } from "./protocol.ts";
interface Env {
  HYPERDRIVE?:{connectionString:string};
  SI_OWNER_SUBJECT?:string;SI_OWNER_ISSUER?:string;SI_OWNER_KEY_ID?:string;SI_OWNER_PUBLIC_KEY?:string;
  SI_AGENT_SUBJECT?:string;SI_AGENT_ISSUER?:string;SI_AGENT_KEY_ID?:string;SI_AGENT_PUBLIC_KEY?:string;
  SI_APPRAISER_SUBJECT?:string;SI_APPRAISER_KEY_ID?:string;SI_APPRAISER_PUBLIC_KEY?:string;
  SI_BROKER_KEY_ID?:string;SI_BROKER_PUBLIC_KEY?:string;SI_BROKER_PRIVATE_KEY?:string;SI_AUDIENCE?:string;
}
function config(env:Env,requireAppraiser=true):BrokerConfig {
  const vals:Record<string,string|undefined>={SI_OWNER_SUBJECT:env.SI_OWNER_SUBJECT,SI_OWNER_ISSUER:env.SI_OWNER_ISSUER,
    SI_OWNER_KEY_ID:env.SI_OWNER_KEY_ID,SI_OWNER_PUBLIC_KEY:env.SI_OWNER_PUBLIC_KEY,
    SI_AGENT_SUBJECT:env.SI_AGENT_SUBJECT,SI_AGENT_ISSUER:env.SI_AGENT_ISSUER,SI_AGENT_KEY_ID:env.SI_AGENT_KEY_ID,
    SI_AGENT_PUBLIC_KEY:env.SI_AGENT_PUBLIC_KEY,SI_APPRAISER_SUBJECT:env.SI_APPRAISER_SUBJECT,
    SI_APPRAISER_KEY_ID:env.SI_APPRAISER_KEY_ID,SI_APPRAISER_PUBLIC_KEY:env.SI_APPRAISER_PUBLIC_KEY,
    SI_BROKER_KEY_ID:env.SI_BROKER_KEY_ID,SI_BROKER_PUBLIC_KEY:env.SI_BROKER_PUBLIC_KEY,SI_BROKER_PRIVATE_KEY:env.SI_BROKER_PRIVATE_KEY,SI_AUDIENCE:env.SI_AUDIENCE};
  const missing=Object.entries(vals).filter(([k,v])=>!v&&(requireAppraiser||!k.startsWith("SI_APPRAISER_"))).map(([k])=>k);
  if(missing.length) throw new Error("broker trust configuration incomplete: "+missing.join(", "));
  return {audience:env.SI_AUDIENCE!,ownerSubject:env.SI_OWNER_SUBJECT!,ownerIssuer:env.SI_OWNER_ISSUER!,
    ownerKeyId:env.SI_OWNER_KEY_ID!,ownerPublicKey:env.SI_OWNER_PUBLIC_KEY!,
    ownerFingerprintPin:"SHA256:EtU+0KFzTQ9hL1Sty5tsVcNAFm3I58x5yPquQrlPjHg",
    agentSubject:env.SI_AGENT_SUBJECT!,agentIssuer:env.SI_AGENT_ISSUER!,agentKeyId:env.SI_AGENT_KEY_ID!,
    agentPublicKey:env.SI_AGENT_PUBLIC_KEY!,appraiserSubject:env.SI_APPRAISER_SUBJECT!,
    appraiserKeyId:env.SI_APPRAISER_KEY_ID!,appraiserPublicKey:env.SI_APPRAISER_PUBLIC_KEY!,
    brokerKeyId:env.SI_BROKER_KEY_ID!,brokerPublicKey:env.SI_BROKER_PUBLIC_KEY!,brokerPrivateKey:env.SI_BROKER_PRIVATE_KEY!};
}
async function readBodyLimited(request:Request,limit:number):Promise<string|null> {
  if(!request.body) return "";
  const reader=request.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  let total=0,result="";
  try {
    while(true) {
      const {done,value}=await reader.read();
      if(done) break;
      total+=value.byteLength;
      if(total>limit) { try { await reader.cancel(); } catch { /* size limit already requires denial */ } return null; }
      result+=decoder.decode(value,{stream:true});
    }
    result+=decoder.decode();
    return result;
  } finally { reader.releaseLock(); }
}
function json(data:unknown,status=200):Response {
  return new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8",
    "cache-control":"no-store","x-content-type-options":"nosniff"}});
}
export default { async fetch(request:Request,env:Env):Promise<Response> {
  const route=new URL(request.url).pathname;
  if(request.method!=="POST"||!["/v1/authorize","/v1/dispatch/consume","/v1/delegations/revoke"].includes(route)) return json({error:"not_found"},404);
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")??"")) return json({error:"application_json_required"},415);
  const declaredLength=Number(request.headers.get("content-length")??"0");
  if(Number.isFinite(declaredLength)&&declaredLength>65536) return json({error:"request_too_large"},413);
  let raw:string|null;
  try { raw=await readBodyLimited(request,65536); }
  catch { return json({error:"invalid_utf8"},400); }
  if(raw===null) return json({error:"request_too_large"},413);
  if(!env.HYPERDRIVE?.connectionString) return json({error:"authority_store_unavailable"},503);
  try {
    let body:unknown;try { body=parseJsonPreservingNumbers(raw); } catch { return json({error:"invalid_json"},400); }
    const cfg=config(env,false),store=new PostgresAuthorityStore(env.HYPERDRIVE);
    if(route==="/v1/dispatch/consume") return json(await consumeDispatchRequest(body,cfg,store));
    if(route==="/v1/delegations/revoke") return json(await recordDelegationRevocation(body,cfg,store));
    return json(await authorizeRequest(body,cfg,store));
  } catch(error) {
    const denied=error instanceof BrokerDenied;
    return json({error:denied?error.reason:"broker_unavailable"},denied?error.status:503);
  }
} };
