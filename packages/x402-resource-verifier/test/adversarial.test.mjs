import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { generateKeyPairSync,sign as cryptoSign } from "node:crypto";
import { preserveEvidence,assessResource,createManifest,signManifest,approveListing,renderCustomerReport } from "../index.mjs";
import { collectRpcEvidence,collectRpcQuorum,collectDocumentationEvidence,collectGitHubEvidence } from "../collectors.mjs";
import { createSubmissionIntake } from "../intake.mjs";
import { attestCollectedEvidence,verifyCollectedEvidenceAttestation,signManifestWithCustody,createCustodySignerAdapter } from "../signing.mjs";

const tx="b".repeat(64), commit="a".repeat(40);
const assess = (s,e,options={}) => assessResource(s,e,{...options,verifyEvidence:()=>true});
function fixture() {
  const evidence=preserveEvidence([
    {id:"owner",kind:"maintainer_authorization",content:JSON.stringify({repository:"acme/service",permissions:{admin:true},checkedCommit:"a".repeat(40)})},
    {id:"docs",kind:"official_documentation",sourceUrl:"https://docs.example",content:"official docs"},
    {id:"repo",kind:"commit_history",content:"history"},
    {id:"ci",kind:"ci_run",content:"ci"},
    {id:"rpc",kind:"rpc_observation",content:JSON.stringify({chainId:8453,blockNumber:100,transactionHash:tx})},
    {id:"receipt",kind:"protocol_settlement_receipt",content:JSON.stringify({protocol:"x402",status:"settled",finalized:true,chainId:8453,transactionHash:tx,asset:"USDC",amount:"0.05",paymentRequestId:"req-1"})}
  ],"2026-12-07T00:00:00.000Z");
  const submission={name:"Sample x402 resource",url:"https://service.example",source:{repositoryUrl:"https://github.com/acme/service",commitSha:commit,ownershipEvidenceIds:["owner"]},
    documentation:{urls:["https://docs.example"],evidenceIds:["docs"]},activity:{evidenceIds:["repo","ci"],ciConclusion:"success",testedCommitSha:commit},
    network:{networkName:"Base",chainId:8453,transactionHash:tx,rpcEvidenceId:"rpc"},settlementClaimed:true,measurementDefinition:"Finalized x402 settlements",
    settlementClaims:[{id:"s1",measurementType:"protocol_settlement",protocolVerified:true,finalized:true,chainId:8453,transactionHash:tx,asset:"USDC",amount:"0.05",paymentRequestId:"req-1",receiptEvidenceId:"receipt"}]};
  return {evidence,submission};
}
test("manifest signing uses a custody capability and self-verifies its exact digest",async()=>{
  const keys=generateKeyPairSync("ed25519");
  const privateKey=keys.privateKey.export({type:"pkcs8",format:"pem"}).toString();
  const publicKey=keys.publicKey.export({type:"spki",format:"pem"}).toString();
  const {evidence,submission}=fixture();
  const assessment=assess(submission,evidence);
  const manifest=createManifest(assessment);
  const signer=createCustodySignerAdapter({signOperation:async({message})=>cryptoSign(null,message,privateKey)});
  const signed=await signManifestWithCustody(manifest,{signer,keyId:"custody-test",keyVersion:"v1",publicKeyResolver:async()=>publicKey});
  assert.equal(signed.signature.custody,"external_kms_or_hsm");
  assert.equal(approveListing(signed,{reviewerId:"reviewer",independentOfOperator:true,decision:"approve",manifestDigest:signed.digest},publicKey).publishable,true);
});
test("collector attestations are cryptographically bound to evidence bytes and identity",async()=>{
  const keys=generateKeyPairSync("ed25519");
  const privateKey=keys.privateKey.export({type:"pkcs8",format:"pem"}).toString();
  const publicKey=keys.publicKey.export({type:"spki",format:"pem"}).toString();
  const [item]=preserveEvidence([{id:"source-1",kind:"official_documentation",content:"captured bytes"}],"2026-12-07T00:00:00.000Z");
  const signed=await attestCollectedEvidence({...item,collectorId:"authichain.docs.v1"},{signer:{sign:async({message})=>cryptoSign(null,message,privateKey)},keyId:"collector-key",keyVersion:"v1"});
  const trustedPublicKeys={"collector-key:v1":publicKey};
  assert.equal(verifyCollectedEvidenceAttestation(signed,{trustedPublicKeys}),true);
  const altered={...signed,contentBase64:Buffer.from("replaced").toString("base64")};
  assert.equal(verifyCollectedEvidenceAttestation(altered,{trustedPublicKeys}),false);
});
test("appraisal fails closed when evidence has no trusted collector verifier",()=>{
  const {evidence,submission}=fixture();
  assert.equal(assessResource(submission,evidence).status,"unverified");
});
test("rejects duplicate evidence identifiers before appraisal",()=>{
  const {evidence,submission}=fixture();
  assert.throws(()=>assess(submission,[...evidence,evidence[0]]),/duplicate_or_invalid_evidence_set/);
});
test("appraisal accepts evidence only after trusted Ed25519 attestation verification",async()=>{
  const keys=generateKeyPairSync("ed25519");
  const privateKey=keys.privateKey.export({type:"pkcs8",format:"pem"}).toString();
  const publicKey=keys.publicKey.export({type:"spki",format:"pem"}).toString();
  const {evidence,submission}=fixture();
  const signer={sign:async({message})=>cryptoSign(null,message,privateKey)};
  const attested=await Promise.all(evidence.map(e=>attestCollectedEvidence({...e,collectorId:"test-collector.v1"},{signer,keyId:"test-collector",keyVersion:"v1"})));
  const trustedPublicKeys={"test-collector:v1":publicKey};
  const result=assessResource(submission,attested,{verifyEvidence:e=>verifyCollectedEvidenceAttestation(e,{trustedPublicKeys})});
  assert.equal(result.score,100);
  assert.equal(result.status,"verified_eligible");
});
test("rejects forged settlement receipt even when submitter sets protocolVerified",()=>{
  const {evidence,submission}=fixture(); const i=evidence.findIndex(x=>x.id==="receipt");
  evidence[i]=preserveEvidence([{id:"receipt",kind:"protocol_settlement_receipt",content:JSON.stringify({protocol:"x402",status:"settled",finalized:true,chainId:8453,transactionHash:"c".repeat(64),asset:"USDC",amount:"0.05",paymentRequestId:"req-1"})}])[0];
  assert.equal(assess(submission,evidence).domains.settlementClaims.status,"fail");
});
test("rejects mismatched chain IDs across RPC and claimed settlement",()=>{
  const {evidence,submission}=fixture(); submission.settlementClaims[0].chainId=1;
  assert.equal(assess(submission,evidence).domains.settlementClaims.status,"fail");
});
test("rejects replayed transaction and payment-request settlements",()=>{
  const {evidence,submission}=fixture(); submission.settlementClaims.push({...submission.settlementClaims[0],id:"s2"});
  assert.equal(assess(submission,evidence).domains.settlementClaims.status,"fail");
});
test("rejects altered evidence bytes after hash capture",()=>{
  const {evidence,submission}=fixture(); evidence[0].contentBase64=Buffer.from("attacker replaced proof").toString("base64");
  assert.equal(assess(submission,evidence).domains.sourceOwnership.status,"fail");
});
test("does not allow a reviewer to publish an altered manifest digest",()=>{
  const {evidence,submission}=fixture(), assessment=assess(submission,evidence);
  const keys=generateKeyPairSync("ed25519"), priv=keys.privateKey.export({type:"pkcs8",format:"pem"}).toString(), pub=keys.publicKey.export({type:"spki",format:"pem"}).toString();
  const signed=signManifest(createManifest(assessment),{privateKeyPem:priv,keyId:"test"});
  const altered={...signed,digest:"0".repeat(64)};
  assert.equal(approveListing(altered,{reviewerId:"reviewer",independentOfOperator:true,decision:"approve",manifestDigest:altered.digest},pub).publishable,false);
});
test("GitHub collector pins commit SHA and rejects upstream mismatch",async()=>{
  const fetchImpl=async url=>new Response(JSON.stringify({sha:"f".repeat(40)}),{status:200});
  await assert.rejects(()=>collectGitHubEvidence({owner:"acme",repo:"svc",commitSha:commit,fetchImpl}),/github_commit_sha_mismatch/);
});
test("GitHub collector confirms pinned commit, CI and authenticated maintainer permission",async()=>{
  const base="https://api.github.com/repos/acme/svc";
  const fetchImpl=async url=>{
    let body;
    if(url===base+"/commits/"+commit) body={sha:commit,commit:{verification:{verified:true}}};
    else if(url===base+"/commits/"+commit+"/check-runs?per_page=100") body={check_runs:[{head_sha:commit,status:"completed",conclusion:"success"}]};
    else if(url===base+"/commits/"+commit+"/status") body={state:"success",statuses:[{state:"success"}]};
    else if(url===base) body={full_name:"acme/svc",owner:{login:"acme"},permissions:{admin:true}};
    else if(url==="https://api.github.com/user") body={login:"maintainer"};
    else throw new Error("unexpected_github_url:"+url);
    return new Response(JSON.stringify(body),{status:200});
  };
  const result=await collectGitHubEvidence({owner:"acme",repo:"svc",commitSha:commit,token:"test-token",expectedMaintainerLogin:"maintainer",fetchImpl,attestEvidence:async e=>({...e,collectorAttestation:{test:true}})});
  assert.equal(result.ciConclusion,"success");
  assert.ok(result.evidence.some(e=>e.kind==="signed_commit"));
  assert.ok(result.evidence.some(e=>e.kind==="maintainer_authorization"));
});
test("documentation collector rejects non-allowlisted hosts and redirects",async()=>{
  await assert.rejects(()=>collectDocumentationEvidence({urls:["https://evil.example/"],allowedHosts:["docs.example"]}),/allowlist/);
  const fetchImpl=async()=>new Response("",{status:302,headers:{location:"https://evil.example"}});
  await assert.rejects(()=>collectDocumentationEvidence({urls:["https://docs.example"],allowedHosts:["docs.example"],fetchImpl}),/upstream_http_302/);
});
test("RPC collector rejects mismatched chain identity",async()=>{
  const fetchImpl=async(_url,opts)=>{const q=JSON.parse(opts.body); return new Response(JSON.stringify({jsonrpc:"2.0",id:1,result:q.method==="eth_chainId"?"0x1":null}),{status:200});};
  await assert.rejects(()=>collectRpcEvidence({rpcUrl:"https://rpc.example",allowedRpcOrigins:["rpc.example"],expectedChainId:8453,transactionHash:tx,fetchImpl}),/rpc_chain_id_mismatch/);
});
test("authenticated intake rejects anonymous and detects altered evidence hash",async()=>{
  const store={createSubmission:async()=>({submissionId:"ok"})};
  const handler=createSubmissionIntake({authenticate:async r=>r.headers.get("authorization")==="Bearer good"?{id:"user-1"}:null,operatorId:"00000000-0000-4000-8000-000000000001",store});
  const denied=await handler(new Request("https://local/submit",{method:"POST",headers:{"content-type":"application/json","idempotency-key":"x"},body:JSON.stringify({submission:{},evidence:[]})}));
  assert.equal(denied.status,401);
  const bad=await handler(new Request("https://local/submit",{method:"POST",headers:{authorization:"Bearer good","content-type":"application/json","idempotency-key":"x"},body:JSON.stringify({submission:{},evidence:[{id:"e",kind:"x",contentBase64:Buffer.from("tampered").toString("base64"),sha256:"0".repeat(64)}]})}));
  assert.equal(bad.status,422);
});
test("RPC collector verifies successful receipt finality and x402 protocol correlation",async()=>{
  const blockHash="c".repeat(64);
  const fetchImpl=async(_url,opts)=>{
    const q=JSON.parse(opts.body); let result;
    if(q.method==="eth_chainId") result="0x2105";
    else if(q.method==="eth_getTransactionReceipt") result={transactionHash:tx,blockNumber:"0x64",blockHash,status:"0x1"};
    else if(q.method==="eth_getBlockByNumber" && q.params[0]==="latest") result={number:"0x70",hash:"d".repeat(64)};
    else result={number:"0x64",hash:blockHash};
    return new Response(JSON.stringify({jsonrpc:"2.0",id:1,result}),{status:200});
  };
  const protocolDecoder=async()=>({protocol:"x402",status:"settled",chainId:8453,transactionHash:tx,paymentRequestId:"req-1",asset:"USDC",amount:"0.05"});
  const result=await collectRpcEvidence({rpcUrl:"https://rpc.example",allowedRpcOrigins:["rpc.example"],expectedChainId:8453,transactionHash:tx,finalityDepth:12,protocolDecoder,fetchImpl});
  assert.equal(result.network.chainId,8453);
  assert.equal(result.evidence.find(x=>x.kind==="protocol_settlement_receipt").kind,"protocol_settlement_receipt");
});
test("RPC quorum accepts matching receipts from distinct configured operators",async()=>{
  const blockHash="c".repeat(64);
  const fetchImpl=async(_url,opts)=>{
    const q=JSON.parse(opts.body); let result;
    if(q.method==="eth_chainId") result="0x2105";
    else if(q.method==="eth_getTransactionReceipt") result={transactionHash:tx,blockNumber:"0x64",blockHash,status:"0x1"};
    else if(q.method==="eth_getBlockByNumber" && q.params[0]==="latest") result={number:"0x70",hash:"d".repeat(64)};
    else result={number:"0x64",hash:blockHash};
    return new Response(JSON.stringify({jsonrpc:"2.0",id:1,result}),{status:200});
  };
  const protocolDecoder=async()=>({protocol:"x402",status:"settled",chainId:8453,transactionHash:tx,paymentRequestId:"req-1",asset:"USDC",amount:"0.05"});
  const providers=["operator-a","operator-b"].map((operatorId,i)=>({operatorId,rpcUrl:"https://rpc-"+i+".example",allowedRpcOrigins:["rpc-"+i+".example"],expectedChainId:8453,transactionHash:tx,finalityDepth:12}));
  const result=await collectRpcQuorum({providers,protocolDecoder,fetchImpl});
  assert.equal(result.independentProviderCount,2);
  assert.equal(new Set(result.evidence.map(e=>e.id)).size,4);
});
test("RPC collector rejects a receipt below configured finality depth",async()=>{
  const blockHash="c".repeat(64);
  const fetchImpl=async(_url,opts)=>{
    const q=JSON.parse(opts.body); let result;
    if(q.method==="eth_chainId") result="0x2105";
    else if(q.method==="eth_getTransactionReceipt") result={transactionHash:tx,blockNumber:"0x64",blockHash,status:"0x1"};
    else if(q.method==="eth_getBlockByNumber" && q.params[0]==="latest") result={number:"0x64",hash:"d".repeat(64)};
    else result={number:"0x64",hash:blockHash};
    return new Response(JSON.stringify({jsonrpc:"2.0",id:1,result}),{status:200});
  };
  const protocolDecoder=async()=>({protocol:"x402",status:"settled",chainId:8453,transactionHash:tx,paymentRequestId:"req-1",asset:"USDC",amount:"0.05"});
  await assert.rejects(()=>collectRpcEvidence({rpcUrl:"https://rpc.example",allowedRpcOrigins:["rpc.example"],expectedChainId:8453,transactionHash:tx,finalityDepth:12,protocolDecoder,fetchImpl}),/rpc_finality_not_reached/);
});
test("RPC quorum rejects providers with conflicting canonical block observations",async()=>{
  const fetchImpl=async(url,opts)=>{
    const q=JSON.parse(opts.body); const host=new URL(url).hostname;
    const blockHash=host.startsWith("rpc-0")?"c".repeat(64):"e".repeat(64);
    let result;
    if(q.method==="eth_chainId") result="0x2105";
    else if(q.method==="eth_getTransactionReceipt") result={transactionHash:tx,blockNumber:"0x64",blockHash,status:"0x1"};
    else if(q.method==="eth_getBlockByNumber" && q.params[0]==="latest") result={number:"0x70",hash:"d".repeat(64)};
    else result={number:"0x64",hash:blockHash};
    return new Response(JSON.stringify({jsonrpc:"2.0",id:1,result}),{status:200});
  };
  const protocolDecoder=async()=>({protocol:"x402",status:"settled",chainId:8453,transactionHash:tx,paymentRequestId:"req-1",asset:"USDC",amount:"0.05"});
  const providers=["operator-a","operator-b"].map((operatorId,i)=>({operatorId,rpcUrl:"https://rpc-"+i+".example",allowedRpcOrigins:["rpc-"+i+".example"],expectedChainId:8453,transactionHash:tx,finalityDepth:12}));
  await assert.rejects(()=>collectRpcQuorum({providers,protocolDecoder,fetchImpl}),/rpc_provider_disagreement/);
});
test("RPC quorum rejects duplicate operator identities",async()=>{
  await assert.rejects(()=>collectRpcQuorum({providers:[
    {operatorId:"same"},{operatorId:"same"}
  ]}),/rpc_operator_independence_not_established/);
});
test("sample report is byte-for-byte reproducible and explicitly unverified",async()=>{
  const evidence=preserveEvidence([
    {id:"owner",kind:"maintainer_authorization",content:JSON.stringify({repository:"acme/service",permissions:{admin:true},checkedCommit:"a".repeat(40)})},
    {id:"docs",kind:"official_documentation",sourceUrl:"https://docs.example",content:"sample docs snapshot"},
    {id:"repo",kind:"commit_history",content:"sample repo activity"},
    {id:"ci",kind:"ci_run",content:"sample exact-head CI"}
  ],"2026-12-07T00:00:00.000Z");
  const submission={
    name:"Sample x402 resource",url:"https://service.example",
    source:{repositoryUrl:"https://github.com/acme/service",commitSha:commit,ownershipEvidenceIds:["owner"]},
    documentation:{urls:["https://docs.example"],evidenceIds:["docs"]},
    activity:{evidenceIds:["repo","ci"],ciConclusion:"success",testedCommitSha:commit},
    network:{networkName:"Base",chainId:8453,transactionHash:tx,rpcEvidenceId:"not-collected"},
    settlementClaimed:true,measurementDefinition:"Finalized x402 protocol settlements",
    settlementClaims:[{id:"sample-unverified",measurementType:"protocol_settlement",protocolVerified:false,finalized:false,chainId:8453,transactionHash:tx,asset:"USDC",amount:"0.05",paymentRequestId:"sample-request",receiptEvidenceId:"not-collected"}]
  };
  const assessment=assess(submission,evidence,{reviewedAt:"2026-12-07T00:00:00.000Z"});
  const report=renderCustomerReport(createManifest(assessment));
  const checkedIn=await readFile(new URL("../examples/sample-customer-report.md",import.meta.url),"utf8");
  assert.equal(report,checkedIn);
  assert.match(report,/Status: unverified/);
  assert.match(report,/Publication requires a valid manifest signature/);
});
