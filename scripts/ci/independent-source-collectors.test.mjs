import test from "node:test";
import assert from "node:assert/strict";
import {collectDocumentationEvidence,collectGitHubEvidence,collectRpcEvidence,DEFAULT_RPC_ALLOWLIST,sha256} from "./independent-source-collectors.mjs";
const sha="a".repeat(40),at="2026-12-08T04:00:00.000Z";
test("GitHub collector binds passing checks to exact requested head",async()=>{
 const adapter={getCommit:async({sha})=>({sha,author:{login:"author"},verification:{verified:false}}),getCheckRuns:async({sha})=>[{name:"unit",head_sha:sha,status:"completed",conclusion:"success"}],getReviews:async()=>[{state:"APPROVED",user:{login:"independent-reviewer"},commit_id:sha}]};
 const r=await collectGitHubEvidence({repo:"owner/repo",sha,pr:7,operatorLogin:"operator"},adapter,{observedAt:at});
 assert.equal(r.status,"COLLECTED_UNVERIFIED");assert.equal(r.independentlyVerified,false);assert.equal(r.evidence.reviewerCandidates[0].login,"independent-reviewer");assert.equal(r.evidence.commitSignatureVerified,false);
});
test("GitHub skipped, stale or pending checks are not passing evidence",async()=>{
 const a={getCommit:async({sha})=>({sha}),getCheckRuns:async({sha})=>[{name:"unit",head_sha:sha,status:"completed",conclusion:"success"},{name:"release",head_sha:sha,status:"completed",conclusion:"skipped"}],getReviews:async()=>[]};
 assert.equal((await collectGitHubEvidence({repo:"owner/repo",sha},a,{observedAt:at})).status,"INCOMPLETE");
});
test("GitHub rejects commit SHA mismatch",async()=>{
 const a={getCommit:async()=>({sha:"b".repeat(40)}),getCheckRuns:async()=>[],getReviews:async()=>[]};
 assert.equal((await collectGitHubEvidence({repo:"owner/repo",sha},a,{observedAt:at})).status,"INCOMPLETE");
});
test("documentation pins exact ref and hashes exact bytes",async()=>{
 const content="# release policy\n",a={readFile:async({ref,path})=>{assert.equal(ref,sha);assert.equal(path,"docs/policy.md");return{content,blobSha:sha};}};
 const r=await collectDocumentationEvidence({repo:"owner/repo",ref:sha,paths:["docs/policy.md"]},a,{observedAt:at});
 assert.equal(r.status,"COLLECTED_UNVERIFIED");assert.equal(r.evidence.files[0].contentSha256,sha256(content));
});
test("documentation blocks path traversal and duplicate paths",async()=>{
 const a={readFile:async()=>({content:"x"})};
 assert.equal((await collectDocumentationEvidence({repo:"owner/repo",ref:sha,paths:["../secret"]},a,{observedAt:at})).status,"INCOMPLETE");
 assert.equal((await collectDocumentationEvidence({repo:"owner/repo",ref:sha,paths:["docs/a.md","docs/a.md"]},a,{observedAt:at})).status,"INCOMPLETE");
});
test("documentation enforces a 2 MiB response bound",async()=>{
 const a={readFile:async()=>({content:"x".repeat(2*1024*1024+1)})};
 assert.equal((await collectDocumentationEvidence({repo:"owner/repo",ref:sha,paths:["docs/large.md"]},a,{observedAt:at})).reason,"file_size_limit_exceeded");
});
test("RPC permits allowlisted endpoint and read-only calls only",async()=>{
 const seen=[],a={call:async r=>{seen.push(r);return{jsonrpc:"2.0",id:r.id,result:{ok:true}};}};
 const r=await collectRpcEvidence({endpoint:DEFAULT_RPC_ALLOWLIST[0],calls:[{id:1,method:"initialize"},{id:2,method:"tools/list"},{id:3,method:"tools/call",params:{name:"verify_record",arguments:{id:"polygon-anchor-1"}}}]},a,{observedAt:at});
 assert.equal(r.status,"COLLECTED_UNVERIFIED");assert.equal(r.evidence.paidCalls,0);assert.equal(r.evidence.writeMethodsInvoked,0);assert.equal(seen.length,3);assert.equal(Object.hasOwn(r.evidence.responses[0],"result"),false);
});
test("RPC blocks unapproved endpoints and non-read-only tools",async()=>{
 const a={call:async()=>({jsonrpc:"2.0",id:1,result:{ok:true}})};
 assert.equal((await collectRpcEvidence({endpoint:"https://example.com/mcp",calls:[{id:1,method:"tools/list"}]},a,{observedAt:at})).status,"INCOMPLETE");
 assert.equal((await collectRpcEvidence({endpoint:DEFAULT_RPC_ALLOWLIST[0],calls:[{id:1,method:"tools/call",params:{name:"negotiate",arguments:{}}}]},a,{observedAt:at})).reason,"tool_not_allowlisted");
});
test("RPC rejects mismatched JSON-RPC IDs and duplicate IDs",async()=>{
 const mismatch={call:async()=>({jsonrpc:"2.0",id:999,result:{ok:true}})};
 assert.equal((await collectRpcEvidence({endpoint:DEFAULT_RPC_ALLOWLIST[0],calls:[{id:1,method:"tools/list"}]},mismatch,{observedAt:at})).reason,"invalid_or_error_jsonrpc_response");
 const good={call:async r=>({jsonrpc:"2.0",id:r.id,result:{}})};
 assert.equal((await collectRpcEvidence({endpoint:DEFAULT_RPC_ALLOWLIST[0],calls:[{id:1,method:"tools/list"},{id:"1",method:"initialize"}]},good,{observedAt:at})).reason,"request_not_allowlisted_or_duplicate_id");
});
test("RPC response payloads are hashed but not retained and oversized responses fail closed",async()=>{
 const a={call:async q=>({jsonrpc:"2.0",id:q.id,result:{secretLikeField:"do-not-copy"}})};
 const r=await collectRpcEvidence({endpoint:DEFAULT_RPC_ALLOWLIST[0],calls:[{id:1,method:"tools/list"}]},a,{observedAt:at});
 assert.equal(Object.hasOwn(r.evidence.responses[0],"result"),false);
 const large={call:async q=>({jsonrpc:"2.0",id:q.id,result:{payload:"x".repeat(1024*1024)}})};
 assert.equal((await collectRpcEvidence({endpoint:DEFAULT_RPC_ALLOWLIST[0],calls:[{id:1,method:"tools/list"}]},large,{observedAt:at})).reason,"response_size_limit_exceeded");
});
test("all collected evidence remains explicitly unverified",async()=>{
 const r=await collectRpcEvidence({endpoint:DEFAULT_RPC_ALLOWLIST[0],calls:[{id:1,method:"tools/list"}]},{call:async q=>({jsonrpc:"2.0",id:q.id,result:{tools:[]}})},{observedAt:at});
 assert.equal(r.independentlyVerified,false);assert.match(r.status,/UNVERIFIED/);
});
