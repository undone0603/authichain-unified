/**
 * Independent source evidence collectors v1.
 * Read-only, dependency-injected adapters. No network clients, credentials,
 * signing, remote mutations, or independent-verification claims.
 */
import { createHash } from "node:crypto";
export const COLLECTOR_VERSION = "authichain-independent-collectors/v1";
export const DEFAULT_RPC_ALLOWLIST = Object.freeze(["https://authichain.com/mcp/free"]);
export const READ_ONLY_RPC_TOOLS = Object.freeze(["verify_record","query_provenance","verify_attestation"]);
const SHA40=/^[a-f0-9]{40}$/i, validText=v=>typeof v==="string"&&v.trim().length>0;
const fail=(source,reason,observedAt)=>Object.freeze({schema:COLLECTOR_VERSION,source,status:"INCOMPLETE",independentlyVerified:false,observedAt,reason});
export function canonicalJson(v){if(v===null||typeof v!=="object")return JSON.stringify(v);if(Array.isArray(v))return "["+v.map(canonicalJson).join(",")+"]";return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonicalJson(v[k])).join(",")+"}";}
export function sha256(v){const b=Buffer.isBuffer(v)?v:Buffer.from(typeof v==="string"?v:canonicalJson(v),"utf8");return createHash("sha256").update(b).digest("hex");}
function observedTime(v){const d=v===undefined?new Date():new Date(v);if(!Number.isFinite(d.getTime()))throw Error("invalid_observed_at");return d.toISOString();}
function safeRepo(v){return typeof v==="string"&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v);}
function safePath(v){return validText(v)&&!v.startsWith("/")&&!v.includes("\\")&&v.split("/").every(p=>p&&p!=="."&&p!=="..")&&!v.includes("\0");}
function safeEndpoint(v,a){if(!validText(v)||!Array.isArray(a)||!a.includes(v))return false;try{const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password&&!u.search&&!u.hash;}catch{return false;}}
function envelope(source,observedAt,status,evidence,limitations){return Object.freeze({schema:COLLECTOR_VERSION,source,status,observedAt,independentlyVerified:false,evidenceSha256:sha256(evidence),evidence,limitations:Object.freeze(limitations)});}

/** Adapter: getCommit({repo,sha}), getCheckRuns({repo,sha}), getReviews({repo,pr}). */
export async function collectGitHubEvidence(input,adapter,options={}){
 const at=observedTime(options.observedAt),{repo,sha,pr,operatorLogin}=input??{};
 if(!safeRepo(repo)||!SHA40.test(sha??"")||(pr!==undefined&&(!Number.isSafeInteger(pr)||pr<1))||!adapter||!["getCommit","getCheckRuns","getReviews"].every(k=>typeof adapter[k]==="function"))return fail("github","invalid_scope_or_adapter",at);
 try{
  const [commit,checks,reviews]=await Promise.all([adapter.getCommit({repo,sha}),adapter.getCheckRuns({repo,sha}),pr===undefined?Promise.resolve([]):adapter.getReviews({repo,pr})]);
  const exact=commit?.sha===sha,runs=Array.isArray(checks)?checks:[],exactRuns=runs.filter(r=>r?.head_sha===sha),stale=runs.length-exactRuns.length;
  const allPass=exactRuns.length>0&&exactRuns.every(r=>r.status==="completed"&&r.conclusion==="success");
  const author=commit?.author?.login??commit?.author?.name??null;
  const candidates=(Array.isArray(reviews)?reviews:[]).filter(r=>r?.state==="APPROVED"&&validText(r?.user?.login)&&r.user.login.toLowerCase()!==String(author??"").toLowerCase()&&r.user.login.toLowerCase()!==String(operatorLogin??"").toLowerCase()).map(r=>({login:r.user.login,state:r.state,commitId:r.commit_id??null}));
  const evidence={repo,requestedSha:sha,observedCommitSha:commit?.sha??null,commitSignatureVerified:commit?.verification?.verified===true,author,checkRuns:exactRuns.map(r=>({name:r.name??null,headSha:r.head_sha,status:r.status,conclusion:r.conclusion??null})),staleOrWrongHeadCheckRunCount:stale,reviewerCandidates:candidates,reviewEvidenceLimitation:"Candidates only; identity and independence require separate verification."};
  return envelope("github",at,exact&&allPass&&stale===0?"COLLECTED_UNVERIFIED":"INCOMPLETE",evidence,["GitHub API responses are not treated as independently signed attestations.","Skipped, pending, failed, stale-head or missing checks never pass.","Reviewer identity, independence and owner authority require separate verification."]);
 }catch{return fail("github","provider_read_failed",at);}
}

/** Adapter: readFile({repo,ref,path}) -> {content,blobSha}. */
export async function collectDocumentationEvidence(input,adapter,options={}){
 const at=observedTime(options.observedAt),{repo,ref,paths}=input??{};
 if(!safeRepo(repo)||!SHA40.test(ref??"")||!Array.isArray(paths)||paths.length<1||paths.length>50||paths.some(p=>!safePath(p))||new Set(paths).size!==paths.length||typeof adapter?.readFile!=="function")return fail("documentation","invalid_scope_or_adapter",at);
 try{
  const files=[];
  for(const path of paths){const f=await adapter.readFile({repo,ref,path});if(!f||!(typeof f.content==="string"||Buffer.isBuffer(f.content))||(f.blobSha!==undefined&&!SHA40.test(f.blobSha)))return fail("documentation","invalid_file_response",at);
   const bytes=Buffer.isBuffer(f.content)?f.content:Buffer.from(f.content,"utf8");if(bytes.length>2*1024*1024)return fail("documentation","file_size_limit_exceeded",at);
   files.push({path,blobSha:f.blobSha??null,byteLength:bytes.length,contentSha256:sha256(bytes)});
  }
  return envelope("documentation",at,"COLLECTED_UNVERIFIED",{repo,ref,files},["Content hashes identify bytes, not authorship or truth.","Adapter must enforce exact-ref reads and must not follow untrusted redirects."]);
 }catch{return fail("documentation","provider_read_failed",at);}
}

/** Adapter: call({endpoint,id,method,params}) -> JSON-RPC envelope. */
export async function collectRpcEvidence(input,adapter,options={}){
 const at=observedTime(options.observedAt),allow=options.allowedEndpoints??DEFAULT_RPC_ALLOWLIST,{endpoint,calls}=input??{};
 if(!safeEndpoint(endpoint,allow)||!Array.isArray(calls)||calls.length<1||calls.length>20||typeof adapter?.call!=="function")return fail("rpc","endpoint_or_adapter_not_allowlisted",at);
 const ids=new Set(),responses=[];
 try{
  for(const req of calls){
   if(!req||!["initialize","tools/list","tools/call"].includes(req.method)||(typeof req.id!=="string"&&!Number.isSafeInteger(req.id))||ids.has(String(req.id)))return fail("rpc","request_not_allowlisted_or_duplicate_id",at);
   ids.add(String(req.id));
   if(req.method==="tools/call"&&(!READ_ONLY_RPC_TOOLS.includes(req.params?.name)||!req.params?.arguments||typeof req.params.arguments!=="object"||Array.isArray(req.params.arguments)))return fail("rpc","tool_not_allowlisted",at);
   const res=await adapter.call({endpoint,id:req.id,method:req.method,params:req.params??{}});
   if(!res||res.jsonrpc!=="2.0"||res.id!==req.id||res.error||!Object.hasOwn(res,"result"))return fail("rpc","invalid_or_error_jsonrpc_response",at);
   const resultBytes=Buffer.from(canonicalJson(res.result),"utf8");
   if(resultBytes.length>1024*1024)return fail("rpc","response_size_limit_exceeded",at);
   responses.push({id:req.id,method:req.method,resultSha256:sha256(resultBytes),resultByteLength:resultBytes.length});
  }
  return envelope("rpc",at,"COLLECTED_UNVERIFIED",{endpoint,responses,paidCalls:0,writeMethodsInvoked:0},["No authentication, payment or write method is performed.","A JSON-RPC success does not prove server identity or business truth.","Endpoint allowlist must be controlled by the trusted operator."]);
 }catch{return fail("rpc","provider_read_failed",at);}
}
